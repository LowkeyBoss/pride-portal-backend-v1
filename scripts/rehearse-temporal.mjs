/** Local-only deterministic source and independent copy; never accepts a URI. */
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, BSON } from 'mongodb';
import { inventory, rehearse } from './temporal-migration.mjs';

const stamp = new Date('2024-02-29T17:01:02.003Z');
const expiry = new Date('2030-01-05T00:00:00.000Z');
const paired = new Date('2024-02-03T00:00:00Z');
const fixtures = {
  staffAccounts: [
    {birthday:'02-29',birthYear:2000,joinedAt:paired,staffSince:'02-03-2024',settings:{updatedAt:stamp,applicationPrivacy:{showHistory:true}}},
    {birthday:'02-29'}, {birthday:'05-06-2001'}, {birthday:'02-29',birthYear:1900},
    {birthday:'2004-02-29',standingHistory:[{date:stamp,score:8}]},
    {birthday:null,joinedAt:'2023-09-29'}, {birthday:'2022-02-29'},
    {staffSince:'2024-01-03',joinedAt:'2024-02-03'},
  ],
  evaluations: [{status:'completed',evaluationDate:stamp,dueAt:'2024-02-28'}, {dueAt:'01/02/2024'}],
  evaluationSchedules:[{nextDueAt:'2030-05-01'}],
  calendarEvents:[{allDay:true,startsAt:'2030-01-02'}, {allDay:true,startsAt:paired}, {allDay:false,startsAt:'2026-12-31T23:30:00-08:00'}],
  staffHistory:[{timeKnown:false,occurredAt:paired}, {timeKnown:true,occurredAt:'2024-12-31T23:59:59'}],
  staffRecords:[{occurredAt:stamp,reviewAt:'2024-02-29',followUpAt:null}],
  trainingAssignments:[{events:[{at:stamp}],dueDate:'2024-05-02'}, {dueDate:stamp}],
  applicationSubmissions:[{answers:{start:'2026-05-04',memo:'04-03-2026'},formSnapshot:{questions:[{id:'start',type:'date'}]}}],
  documents:[{collaboratorDrafts:[{createdAt:stamp,baseDocumentUpdatedAt:stamp,updatedAt:stamp}]}],
  staffSessions:[{absoluteExpiresAt:expiry}],rateLimitHits:[{windowStart:stamp,expiresAt:expiry}],
  changelogs:[{precision:'date',recordedAt:'2024-02-29'},{precision:'time',recordedAt:stamp}],
  auditLogs:[{createdAt:'2024-02-29T19:01:02.003+02:00'}, {createdAt:null}],
};
const mongo = await MongoMemoryServer.create();
const client = new MongoClient(mongo.getUri(),{directConnection:true});
try {
  await client.connect();
  const source = client.db('synthetic_legacy');
  const db = client.db('phase3b_copy_example');
  await assert.rejects(rehearse(source,true),/loopback/);
  await assert.rejects(rehearse(db,true),/marker/);
  await db.collection('_disposable').insertOne({_id:'phase3b',purpose:'synthetic-rehearsal'});
  for (const name of Object.keys(inventory)) {
    const docs = (fixtures[name] ?? [{}]).map((row,i) => ({_id:`fixture${i}`,createdAt:stamp,...row}));
    await source.collection(name).insertMany(docs);
    await db.collection(name).insertMany(await source.collection(name).find().toArray());
  }
  async function contents(d) {
    return Promise.all(Object.keys(inventory).map(async name => BSON.serialize({docs:await d.collection(name).find().sort({_id:1}).toArray()})));
  }
  const before = await contents(source);
  const dry = await rehearse(db);
  assert.deepEqual(await contents(db),before);
  const after = await rehearse(db,true);
  const get = (name,i=0) => db.collection(name).findOne({_id:`fixture${i}`});
  const person = await get('staffAccounts');
  assert.equal(person.birthday,'02-29-2000');
  assert.equal(person.joinedAt,'02-03-2024');
  assert.equal(person.settings.updatedAt,stamp.toISOString());
  assert.equal(person.settings.applicationPrivacy.showHistory,true);
  assert.equal(person.updatedAt,undefined);
  for (const i of [1,2,3,6,7]) assert.deepEqual(await get('staffAccounts',i),await source.collection('staffAccounts').findOne({_id:`fixture${i}`}));
  assert.equal((await get('evaluations')).completedAt,stamp.toISOString());
  assert.equal((await get('evaluations')).evaluationDate,'02-29-2024');
  assert.equal((await get('documents')).collaboratorDrafts[0].baseDocumentUpdatedAt,stamp.toISOString());
  assert.equal((await get('trainingAssignments')).events[0].at,stamp.toISOString());
  assert.equal((await get('calendarEvents',2)).startsAt,'2027-01-01T07:30:00.000Z');
  assert.deepEqual((await get('applicationSubmissions')).answers,{start:'05-04-2026',memo:'04-03-2026'});
  for (const name of ['staffSessions','rateLimitHits']) assert.deepEqual((await get(name)).purgeAt,expiry);
  assert.equal((await get('auditLogs')).createdAt,stamp.toISOString());
  assert.equal((await get('auditLogs',1)).createdAt,null);
  assert.deepEqual(await contents(source),before);
  const heldIds = {staffAccounts:[1,2,3,6,7],evaluations:[1],calendarEvents:[1],staffHistory:[0,1],trainingAssignments:[1]};
  for(const [name,indices] of Object.entries(heldIds)) {
    assert.equal(after.collections[name].held,indices.length);
    for(const i of indices) {
      const original=await source.collection(name).findOne({_id:`fixture${i}`});
      assert.deepEqual(BSON.serialize(await get(name,i)),BSON.serialize(original));
    }
  }
  const once = await contents(db);
  const repeat = await rehearse(db,true);
  assert.deepEqual(await contents(db),once);
  function total(report) {
    const entries = Object.values(report.collections);
    return Object.fromEntries(['scanned','held','eligible','written'].map(field => [field, entries.reduce((sum,c)=>sum+c[field],0)]));
  }
  assert.equal(total(dry).eligible,total(after).written);
  assert.equal(total(repeat).written,0);
  console.log(JSON.stringify({fixture:'synthetic only; no customer or deployment access', dry:total(dry), apply:total(after),repeat:total(repeat),
    unchangedSource:true,unchangedDryRun:true,identicalRepeat:true,...after},null,2));
} finally { await client.close(); await mongo.stop(); }
