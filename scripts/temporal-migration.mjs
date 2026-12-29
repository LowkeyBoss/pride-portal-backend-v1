/**
 * Phase 3B rehearsal tool. Node 22.18+. No environment/URI input or DAL
 * bootstrap (the app's DAL creates indexes). Only an explicitly marked,
 * direct, loopback copy may be inspected or changed. Never use on live data.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { MongoClient } from 'mongodb';
import { canonicalDate, parseInstant, utcDay } from '../src/lib/dates.ts';

const legacy = JSON.parse(readFileSync(new URL('legacy-temporal-fields.json', import.meta.url), 'utf8'));
const additions = {
  staffAccounts: ['terminatedAt','passwordChangedAt','lastLoginAt'],
  permissionOverrides: ['permissionGrantedAt','permissionRevokedAt'],
  evaluations: ['completedAt'],
  staffHistory: ['eventDate'],
  trainingTracks: ['publishedAt'], trainingModules: ['publishedAt'],
  applications: ['publishedAt'], changelogs: ['publishedAt','deletedAt'],
  applicationSubmissions: ['answers[date]'],
  staffSessions: ['purgeAt'], rateLimitHits: ['purgeAt'],
};
const dayFields = new Set(['birthday', 'staffSince', 'joinedAt', 'reviewAt', 'followUpAt', 'dueDate', 'dueAt', 'evaluationDate', 'nextEvaluationDate', 'nextDueAt', 'eventDate', 'answers[date]']);
export function target(path, row) {
  if (path === 'purgeAt') return 'BSON TTL index key';
  if (path === 'birthYear') return 'year (unchanged)';
  if (dayFields.has(path)) return 'MM-DD-YYYY';
  if (['startsAt','endsAt','releasedAt','recordedAt'].includes(path)) {
    if (!row) return 'day or UTC instant by precision';
    if (row.allDay === true || row.precision === 'date') return 'MM-DD-YYYY';
  }
  return 'UTC ISO 8601';
}
export const inventory = Object.fromEntries(Object.entries(legacy).map(([name, paths]) => [
  name, [...new Set([...paths,'createdAt','updatedAt',...(additions[name] ?? [])])],
]));

function values(path,row) {
  if (path === 'answers[date]') {
    const questions = row.formSnapshot?.questions;
    if (!Array.isArray(questions)) return [];
    return questions.filter(q => q?.type === 'date').map(q => {
      if (typeof q.id !== 'string' || !/^[\w:-]+$/.test(q.id)) return [path, undefined, 'review snapshot question ID'];
      return [`answers.${q.id}`, row.answers?.[q.id]];
    });
  }
  if (path.includes('[].')) {
    const [field, key] = path.split('[].');
    if (row[field] == null) return [];
    if (!Array.isArray(row[field])) return [[path, row[field], 'invalid array']];
    return row[field].map((entry,index) => [`${field}.${index}.${key}`, entry?.[key]]);
  }
  return [[path, path.split('.').reduce((obj,key) => obj?.[key], row)]];
}
function describe(v) {
  if (v === undefined) return 'absent';
  if (v === null) return 'null';
  if (v instanceof Date) return 'BSON Date';
  if (typeof v !== 'string') return typeof v;
  if (v === '') return 'blank';
  if (parseInstant(v)) return 'zoned ISO string';
  if (canonicalDate(v,'YYYY-MM-DD')) return 'YYYY-MM-DD';
  if (/^\d\d-\d\d$/.test(v)) return 'partial MM-DD';
  if (canonicalDate(v)) return 'NN-NN-YYYY';
  return 'other string';
}
function convert(name,path,value,row) {
  const type = target(path,row);
  if (value === undefined || value === null) return {};
  if (path === 'birthYear') return Number.isInteger(value) && value >= 1900 && value <= 9999 ? {} : { issue: 'review year' };
  if (path === 'purgeAt') return value instanceof Date && Number.isFinite(value.getTime()) ? {} : { issue: 'invalid TTL key' };
  const instant = value instanceof Date ? (Number.isFinite(value.getTime()) ? value : null) : parseInstant(value);
  if (type === 'UTC ISO 8601') {
    if (!instant) return { issue: 'invalid or unzoned instant' };
    return { normalized: instant.toISOString() };
  }
  if (path === 'birthday' && typeof value === 'string' && /^\d\d-\d\d$/.test(value)) {
    const day = Number.isInteger(row.birthYear) && canonicalDate(`${value}-${row.birthYear}`);
    return day ? {normalized: day} : {issue:'incomplete birthday or invalid leap year'};
  }
  // The previous evaluation writer used its own completion clock. Retain the
  // exact instant in completedAt when splitting a known completion, never when
  // inferring from an unrelated updatedAt or a date-only entry.
  if (path === 'evaluationDate' && instant && row.status === 'completed' && value instanceof Date) {
    if (row.completedAt != null && String(new Date(row.completedAt).getTime()) !== String(instant.getTime())) return {issue:'different completion instants'};
    return {normalized: utcDay(instant), extra: {completedAt:instant.toISOString()}};
  }
  if (instant) {
    // Only the 3A staff writer had corroborating provenance for UTC midnight.
    if (name === 'staffAccounts' && path === 'joinedAt' && instant.toISOString().endsWith('T00:00:00.000Z') &&
        (canonicalDate(row.staffSince) === utcDay(instant) || canonicalDate(row.staffSince,'YYYY-MM-DD') === utcDay(instant))) {
      return { normalized: utcDay(instant) };
    }
    return {issue:'confirm timezone and original civil day'};
  }
  const isoDay = canonicalDate(value,'YYYY-MM-DD');
  const day = isoDay ?? canonicalDate(value);
  if (!day) return {issue:'invalid or unknown calendar format'};
  const reversed = canonicalDate(value, 'DD-MM-YYYY');
  const pairedJoin = path === 'staffSince' && row.joinedAt instanceof Date && Number.isFinite(row.joinedAt.getTime()) &&
    row.joinedAt.toISOString().endsWith('T00:00:00.000Z') && utcDay(row.joinedAt) === day;
  if (reversed && reversed !== day && row.temporalVersion !== 1 && !pairedJoin) return {issue:'ambiguous month and day'};
  if (path === 'birthday' && row.birthYear != null && row.birthYear !== Number(day.slice(-4))) return {issue:'conflicting year'};
  return {normalized:day};
}

function bump(obj,k) { obj[k] = (obj[k] ?? 0)+1; }
export function plan(name, row, fields) {
  const changes = {}, issues = [], changed = new Set();
  for (const path of inventory[name]) {
    const metric = fields[path];
    const entries = values(path,row);
    if (!entries.length) bump(metric.sources, 'not applicable');
    for (const [key,value,error] of entries) {
      bump(metric.sources,describe(value));
      const result = error ? {issue:error} : convert(name,path,value,row);
      if (result.issue) { issues.push(path); bump(metric.manual,result.issue); continue; }
      if (result.normalized !== undefined && result.normalized !== value) {
        changes[key] = result.normalized;
        changed.add(path);
      }
      if (result.extra && row.completedAt == null) {
        Object.assign(changes,result.extra);
        changed.add('completedAt');
      }
    }
  }
  if (name === 'staffHistory' && row.timeKnown === false && row.eventDate == null) {
    bump(fields.eventDate.manual,'confirm original civil day'); issues.push('eventDate');
  }
  if (name === 'staffAccounts') {
    const a = changes.staffSince ?? row.staffSince;
    const b = changes.joinedAt ?? row.joinedAt;
    if (a && b && canonicalDate(a) && canonicalDate(b) && a !== b) {
      issues.push('staffSince'); bump(fields.staffSince.manual,'conflicting join dates');
    }
  }
  if (name === 'rateLimitHits' || name === 'staffSessions') {
    const expiry = name === 'rateLimitHits' ? 'expiresAt' : 'absoluteExpiresAt';
    const time = parseInstant(changes[expiry] ?? row[expiry]);
    if (time && row.purgeAt == null) { changes.purgeAt = time; changed.add('purgeAt'); }
    else if (time && row.purgeAt instanceof Date && time.getTime() !== row.purgeAt.getTime()) {
      issues.push('purgeAt'); bump(fields.purgeAt.manual,'conflicting TTL key');
    }
  }
  for (const path of changed) {
    fields[path].affected++;
    if (!issues.length) fields[path].eligible++;
  }
  return { changes, issues, changed };
}

export async function rehearse(db, apply = false) {
  const opts = db.client.options;
  if (!/^phase3b_copy_[a-z0-9_]+$/.test(db.databaseName) || !opts.directConnection || opts.hosts.length !== 1 || opts.hosts[0].host !== '127.0.0.1') {
    throw new Error('Only a direct loopback phase3b_copy_* database is supported.');
  }
  if (!await db.collection('_disposable').findOne({ _id: 'phase3b', purpose:'synthetic-rehearsal' })) {
    throw new Error('Missing rehearsal marker.');
  }
  const collections = {};
  for (const [name,paths] of Object.entries(inventory)) {
    const fields = Object.fromEntries(paths.map(path => [path, {
      legacy: legacy[name].includes(path), target:target(path), sources:{}, affected:0, eligible:0, written:0, manual:{},
    }]));
    const stats = { scanned:0, eligible:0, written:0, held:0, fields };
    const col = db.collection(name);
    for await (const row of col.find({})) {
      stats.scanned++;
      const {changes,issues,changed} = plan(name,row,fields);
      if (issues.length) { stats.held++; continue; } // never partially migrate a held record
      if (!changed.size) continue;
      stats.eligible++;
      if (apply === true) {
        // Compare the entire BSON document, including absence/null distinctions.
        const result = await col.updateOne({_id:row._id, $expr:{$eq:['$$ROOT',{$literal:row}]}},
          {$set:{...changes,temporalVersion:1}});
        if (result.matchedCount !== 1) throw new Error('Concurrent change; stop and re-inventory the isolated copy.');
        stats.written++;
        for (const key of changed) fields[key].written++;
      }
    }
    collections[name]=stats;
  }
  return { scope: 'disposable loopback only', mode: apply ? 'apply-copy' : 'dry-run', collections };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , port, dbName, mode] = process.argv;
  if (!/^\d{4,5}$/.test(port) || !/^phase3b_copy_[a-z0-9_]+$/.test(dbName) || (mode && mode !== '--apply-copy')) {
    throw new Error('Usage: node scripts/temporal-migration.mjs <loopback-port> <phase3b_copy_name> [--apply-copy]');
  }
  const client = new MongoClient(`mongodb://127.0.0.1:${port}`, {directConnection:true});
  try { await client.connect(); console.log(JSON.stringify(await rehearse(client.db(dbName), mode === '--apply-copy'), null, 2)); }
  finally { await client.close(); }
}
