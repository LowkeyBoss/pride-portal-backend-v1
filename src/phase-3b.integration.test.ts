import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { authed,call,loginAs,seedAccount,seedActors,startTestDatabase,type Actors,type Handler } from '@/test-harness';
import { collection,findMany,getDb,insertDoc,updateById,type AuditLogDoc,type PermissionOverrideDoc } from '@/db';
import { BASELINE_PERMISSIONS,computeEffectivePermissions,OWNER_ONLY,RANKS,TERMINATION } from '@/lib/permissions';
import { utcDay } from '@/lib/dates';
import * as policy from '@/app/api/permissions/route';
import { GET as documents } from '@/app/api/documents/route';
import { GET as notifications } from '@/app/api/notifications/route';
import { GET as effective } from '@/app/api/permissions/effective/route';
import { PATCH as administer } from '@/app/api/staff/administration/route';
import { PATCH as status } from '@/app/api/auth/sessions/route';
import { GET as directory } from '@/app/api/staff/route';
import * as profile from '@/app/api/staff/[id]/route';
import { GET as summary } from '@/app/api/dashboard/summary/route';
import { GET as search } from '@/app/api/search/route';
import { GET as audit } from '@/app/api/audit/route';
import * as applications from '@/app/api/applications/route';
import * as submissions from '@/app/api/applications/submissions/route';
import * as logs from '@/app/api/changelogs/route';
import * as calendar from '@/app/api/calendar-events/route';
import * as catalog from '@/app/api/training/catalog/route';
import * as settings from '@/app/api/settings/route';
import * as privacy from '@/app/api/applications/privacy/route';
import { POST as submit } from '@/app/api/public/applications/route';
import * as records from '@/app/api/staff-records/route';
import * as evaluations from '@/app/api/evaluations/route';
import { GET as history } from '@/app/api/staff/[id]/applications/route';

const db = await startTestDatabase({ isolatedReplicaSet: true });
type TestActor=Actors['owner'];
type Row=Record<string,unknown>;
const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
let a:Actors;
beforeAll(async()=>{
  expect(db.ready,'Phase 3B requires an isolated replica set').toBe(true);
  a=await seedActors('p3b');
});
afterAll(()=>db.stop());
const get=(actor:TestActor, handler:Handler, path:string,id?:string)=>call(handler,'GET',`/api/${path}`,authed(actor.session,{params:id ? {id}:undefined}));
const write=(actor:TestActor,handler:Handler,path:string,body:Row,method='PATCH',id?:string)=>call(handler,method,`/api/${path}`,authed(actor.session,{body,params:id ? {id}:undefined}));
const member=(actor:TestActor,id:string)=>get(actor,profile.GET,`staff/${id}`,id);
const snapshot=async()=>(await get(a.owner,policy.GET,'permissions')).body;
const change=async (target:string,permission:string,effect='allow',scope='user',actor=a.owner)=>{
  const s=await snapshot();
  return call(policy.PUT,'PUT','/api/permissions',authed(actor.session,{headers:{'If-Match':String(s.revision)},body:{scope,target,permission,effect}}));
};
const allowed=async(actor:TestActor,key:string)=>((await get(actor,effective,'permissions/effective')).body.permissions as string[]).includes(key);
const raw=async(name:string,id:string)=>(await (await getDb()).collection<{_id:string;[key:string]:unknown}>(name).findOne({_id:id}))!;
const reason='confidential administrative reference 3872';
const remove=(actor:TestActor,id:string,alternate=false)=>write(actor,alternate?status:administer,alternate?'auth/sessions':'staff/administration',{
  staffId:id,status:'terminated',reason,actorId:'untrusted',terminatedAt:'1970-01-01T00:00:00Z',targetRank:'junior_mod',
});

describe('server authority across staff surfaces',()=>{
  it('limits nested identities, search, direct access, private history, and applications before serialization',async()=>{
    const today=utcDay(new Date());
    const birthday=today.slice(0,6)+'2000';
    await updateById('staffAccounts',a.mod.id,{displayName:'Roster Example',birthday,birthdayVisible:true,email:'redacted@example.test',discordUsername:'private-contact',standingNotes:'private-note',bio:'private-profile'});
    const list=await get(a.junior,directory,'staff');
    const row=(list.body.staff as Row[]).find(x=>x.id===a.mod.id)!;
    expect(Object.keys(row).sort()).toEqual(['avatar','displayName','id','modId','pronouns','rank','role','status']);
    expect((await member(a.junior,a.mod.id)).status).toBe(403);
    expect((await member(a.junior,a.junior.id)).status).toBe(200);
    const q=await get(a.junior,search,'search?q=Roster');
    expect(q.text).toContain('Roster Example');
    const home=await get(a.junior,summary,'dashboard/summary');
    expect(home.status).toBe(200);
    for(const surface of [home,list,q]){
      expect(surface.text).not.toMatch(/private-|redacted@|standingNotes|tokenVersion|passwordHash|upcomingBirthdays|byStanding/);
      expect(surface.text).not.toContain(birthday);
    }
    expect((await get(a.owner,summary,'dashboard/summary')).text).toContain(birthday);
    expect((await get(a.junior,submissions.GET,'applications/submissions')).status).toBe(403);
    expect((await get(a.mod,submissions.GET,'applications/submissions')).status).toBe(403);
    expect((await get(a.junior,history,`staff/${a.mod.id}/applications`,a.mod.id)).status).toBe(403);
    expect((await get(a.junior,records.GET,'staff-records')).status).toBe(403);
    expect((await get(a.junior,evaluations.GET,`evaluations?staffId=${a.mod.id}`)).status).toBe(403);
    const owner=await member(a.owner,a.mod.id);
    expect(owner.body.staff).toMatchObject({birthday,email:'redacted@example.test',standingNotes:'private-note'});
    expect(owner.text).not.toMatch(/tokenVersion|passwordHash|mustChangePassword/);
  });
  it('separates basic, full, contact, private, notes, and directory scope even after an immediate change',async()=>{
    expect((await change(a.junior.id,'view:staff_profile')).status).toBe(200);
    const richer=await member(a.junior,a.mod.id);
    expect(richer.status).toBe(200);
    expect(richer.text).toContain('private-profile');
    expect(richer.text).not.toMatch(/private-note|redacted@|birthday|standing|discord|statistics|accountStatus/);
    await change(a.junior.id,'view:staff_contact');
    expect((await member(a.junior,a.mod.id)).text).toContain('redacted@example.test');
    await change(a.junior.id,'view:staff_contact','deny');
    await change(a.junior.id,'view:staff_private');
    const personal=await member(a.junior,a.mod.id);
    expect(personal.body.staff).toHaveProperty('statistics');
    expect(personal.text).not.toMatch(/private-note|redacted@|birthday/);
    await change(a.junior.id,'view:staff_notes');
    expect((await member(a.junior,a.mod.id)).text).toContain('private-note');
    for(const key of ['view:staff_notes','view:sensitive_info','view:staff_profile','view:directory']) await change(a.junior.id,key,'deny');
    expect((await get(a.junior,directory,'staff')).status).toBe(403);
    expect((await get(a.junior,search,'search?q=Roster')).text).not.toContain('Roster Example');
    expect((await member(a.junior,a.junior.id)).status).toBe(200);
    expect(await allowed(a.junior,'view:staff_private')).toBe(false);
    await change(a.junior.id,'view:directory');
    expect((await get(a.junior,directory,'staff')).status).toBe(200);
  });
  it('validates lower edits, persists through reauthentication and clears optional fields without inventing contacts',async()=>{
    const patch=(actor:TestActor,body:Row)=>write(actor,profile.PATCH,`staff/${a.junior.id}`,body,'PATCH',a.junior.id);
    const data={birthday:'02-29-2004',avatarUrl:'https://res.cloudinary.com/demo/image/upload/sample.jpg',email:'self@example.test'};
    expect((await patch(a.admin,data)).status).toBe(200);
    const relogin=await loginAs(a.junior.username);
    expect(relogin.status).toBe(200);
    expect((await member({...a.junior,session:relogin},a.junior.id)).body.staff).toMatchObject(data);
    for(const birthday of ['02-29-1900','02-29','2030-02-28','12-31-9999']) expect((await patch(a.admin,{birthday})).status).toBe(400);
    expect((await patch(a.junior,{birthday:null,email:null,avatarUrl:null})).body.staff).toMatchObject({email:'',avatarUrl:null,birthday:''});
    expect((await raw('staffAccounts',a.junior.id)).email).toBeNull();
  });
  it('distinguishes unauthorized dispatch from authorized invalid evaluation and internal-record payloads',async()=>{
    for(const actor of [a.junior,a.mod])expect((await write(actor,evaluations.POST,'evaluations',{},'POST')).status).toBe(403);
    expect((await write(a.senior,evaluations.POST,'evaluations',{},'POST')).status).toBe(400);
    const body={staffId:a.junior.id,severity:'low',type:'performance_concern',title:'check',description:'detail',internalNotes:'restricted memorandum'};
    expect((await write(a.senior,records.POST,'staff-records',{...body,staffId:a.admin.id,type:'note'},'POST')).status).toBe(403);
    expect((await write(a.senior,records.POST,'staff-records',body,'POST')).status).toBe(400);
    const post={...body,occurredAt:'2025-12-01T18:40:00-08:00',followUpAt:'02-29-2028'};
    expect((await write(a.senior,records.POST,'staff-records',{...post,type:'note'},'POST')).status).toBe(400);
    const created=await write(a.senior,records.POST,'staff-records',post,'POST');
    expect(created.status).toBe(201);
    expect(created.body.record).toMatchObject({occurredAt:'2025-12-02T02:40:00.000Z',followUpAt:'02-29-2028'});
    expect(created.text).not.toContain('restricted memorandum');
    expect((await get(a.senior,records.GET,'staff-records?q=memorandum')).body.records).toEqual([]);
    expect((await get(a.owner,records.GET,'staff-records?q=memorandum')).text).toContain('restricted memorandum');
  });
});

describe('independent immutable rank rules and audited changes',()=>{
  it('replaces equivalent decisions atomically and enforces individual allow/revoke on the same session',async()=>{
    const key='view:documents', alias='view:handbook';
    expect(BASELINE_PERMISSIONS.moderator).toContain(key);
    expect((await change('moderator',key,'deny','rank')).status).toBe(200);
    expect((await change(a.mod.id,key,'deny')).status).toBe(200);
    expect((await change(a.mod.id,alias)).status).toBe(200);
    expect(await allowed(a.mod,key)).toBe(true);
    expect((await get(a.mod,documents,'documents')).status).toBe(200);
    expect((await change(a.mod.id,key,'deny')).status).toBe(200);
    expect(await allowed(a.mod,alias)).toBe(false);
    expect((await get(a.mod,documents,'documents')).status).toBe(403);
    const end=await snapshot();const row=(end.overrides as Row[]).find(o=>o.scope==='user'&&o.target===a.mod.id&&o.permission===key)!;
    expect((await call(policy.DELETE,'DELETE','/api/permissions',authed(a.owner.session,{headers:{'If-Match':String(end.revision)},body:{id:row.id}}))).status).toBe(200);
    expect(await allowed(a.mod,key)).toBe(false);
    await change('moderator',key,'allow','rank');
    expect(await allowed(a.mod,key)).toBe(true);
    const before=(await snapshot()).revision;
    for(const attempt of [[a.junior.id,'view:application_submissions'],[a.mod.id,'view:staff_applications_bypass'],[a.mod.id,TERMINATION],[a.admin.id,'manage:permissions']]){
      const r=await change(attempt[0],attempt[1]);expect(r.status).toBe(403);
    }
    expect((await snapshot()).revision).toBe(before);
  });
  it('has exactly five rank baselines and immutable gates under direct grants',async()=>{
    const s=await snapshot();
    expect(s.ranks).toEqual(['junior_mod','moderator','senior_mod','admin','owner']);
    expect(s.baseline).toEqual(BASELINE_PERMISSIONS);
    for (const actor of [a.admin,a.senior,a.mod,a.junior]) {
      expect(await allowed(actor,'view:ip_details')).toBe(false);
      expect(await allowed(actor,'view:login_history')).toBe(false);
    }
    for(const rank of RANKS.filter(r=>r!=='owner')){
      for(const key of OWNER_ONLY)expect(computeEffectivePermissions(rank,[{scope:'user',permission:key,effect:'allow'}]).has(key)).toBe(false);
      expect(BASELINE_PERMISSIONS[rank]).not.toContain(TERMINATION);
    }
    for(const actor of [a.admin,a.senior,a.mod,a.junior]){
      expect((await get(actor,policy.GET,'permissions')).status).toBe(403);
      expect((await change(a.admin.id,TERMINATION,'allow','user',actor)).status).toBe(403);
      expect((await write(actor,policy.DELETE,'permissions',{reset:true,confirm:'reset-permissions'},'DELETE')).status).toBe(403);
    }
    for(const invalid of [a.owner.id,a.senior.id,a.mod.id,a.junior.id])expect((await change(invalid,TERMINATION)).status).toBe(403);
    expect((await change('admin','delete:changelog','allow','rank')).status).toBe(403);
  });
  it('discards legacy grants, applies exceptions, all-Admins resets and next-request revocation with live sessions',async()=>{
    await insertDoc<PermissionOverrideDoc>('permissionOverrides',{_id:'legacy',scope:'user',subject:a.admin.id,permission:TERMINATION,effect:'allow',createdAt:new Date(),createdBy:a.owner.id});
    const peer=await seedAccount({username:'p3b-other-admin',rank:'admin'},{insertOnly:true});
    const other={id:peer.id,username:peer.username,session:await loginAs(peer.username)};
    expect(await allowed(a.admin,TERMINATION)).toBe(false);
    expect((await remove(a.admin,a.junior.id,true)).status).toBe(403);
    const one=await change(a.admin.id,TERMINATION);
    expect(one.status).toBe(200);
    expect(await allowed(a.admin,TERMINATION)).toBe(true);
    expect(await allowed(other,TERMINATION)).toBe(false);
    const recipient=(one.body.overrides as Row[]).find(r=>r.permission===TERMINATION)!;
    expect(recipient.updatedBy).toBe(a.owner.id);
    expect(recipient.permissionGrantedAt).toMatch(iso);
    for(const id of [a.owner.id,a.admin.id,peer.id])for(const alternate of [true,false])expect((await remove(a.admin,id,alternate)).status).toBe(403);
    expect((await write(a.admin,administer,'staff/administration',{staffId:a.mod.id,action:'remove'})).status).toBe(400);
    await change(a.admin.id,TERMINATION,'deny');
    expect((await remove(a.admin,a.mod.id)).status).toBe(403);
    const all=await change('admin',TERMINATION,'allow','rank');
    expect(all.status).toBe(200);
    for(const actor of [a.admin,other])expect(await allowed(actor,TERMINATION)).toBe(true);
    const rows=all.body.members as Row[];
    expect(rows.find(m=>m.id===peer.id)?.effective).toContain(TERMINATION);
    await change(peer.id,TERMINATION,'deny');
    expect(await allowed(a.admin,TERMINATION)).toBe(true);
    expect(await allowed(other,TERMINATION)).toBe(false);
    expect((await change('admin',TERMINATION,'deny','rank')).status).toBe(200);
    for(const actor of [a.admin,other])expect(await allowed(actor,TERMINATION)).toBe(false);
    await change(a.admin.id,TERMINATION);
    const victim=await seedAccount({username:'p3b-lower',rank:'senior_mod'},{insertOnly:true});
    const old=await loginAs(victim.username);
    expect((await remove(a.admin,victim.id,true)).status).toBe(200);
    const terminated=await raw('staffAccounts',victim.id);
    expect(terminated.terminatedAt).toMatch(iso);
    expect(terminated.terminatedAt).not.toContain('1970');
    expect((await call(directory,'GET','/api/staff',authed(old))).status).toBe(401);
    const login=await loginAs(victim.username);
    expect(login.status).toBe(401);
    expect(login.body.code).toBe('account_terminated');
    expect(JSON.stringify(login.body)).not.toContain(reason);
    expect((await remove(a.owner,peer.id)).status).toBe(200);
    expect((await remove(a.owner,a.owner.id)).status).toBe(403);
    expect((await raw('staffAccounts',a.owner.id)).status).toBe('active');
    expect((await get(a.admin,audit,'audit?action=staff.remove')).body.items).toEqual([]);
    expect((await get(a.admin,directory,'staff')).text).not.toContain(reason);
    const events=(await get(a.owner,audit,'audit?action=staff.remove')).body.items as Row[];
    expect(events).toContainEqual(expect.objectContaining({actorId:a.admin.id,entityId:victim.id,metadata:expect.objectContaining({reason,terminatedAt:terminated.terminatedAt})}));
    const allEvent=(all.body.history as Row[]).find(e=>e.entityId==='admin')!;
    expect(allEvent.metadata).toMatchObject({scope:'rank',effect:'allow',recipients:expect.arrayContaining([a.admin.id,peer.id])});
    const revoke=(await change(a.admin.id,TERMINATION,'deny')).body;
    expect((revoke.overrides as Row[]).find(r=>r.target===a.admin.id)?.permissionRevokedAt).toMatch(iso);
    expect(await allowed(a.admin,TERMINATION)).toBe(false);
  });
  it('protects changelog archive, unpublish, deleted and alternate edits and retains the evidence',async()=>{
    const data={title:'New build',description:'A',precision:'date',recordedAt:'12-31-2027',status:'published'};
    const create=await write(a.admin,logs.POST,'changelogs',data,'POST');
    expect(create.status).toBe(201);
    const id=String((create.body.entry as Row).id);
    expect((await write(a.admin,logs.PATCH,'changelogs',{id,title:'B'})).status).toBe(200);
    for(const actor of [a.junior,a.mod,a.senior,a.admin]){
      expect((await write(actor,logs.POST,'changelogs',{...data,status:'archived'},'POST')).status).toBe(403);
      for(const patch of [{status:'archived'},{action:'archive'},{status:'draft'}])expect((await write(actor,logs.PATCH,'changelogs',{id,...patch})).status).toBe(403);
      expect((await write(actor,logs.DELETE,`changelogs?id=${id}`,{},'DELETE')).status).toBe(403);
    }
    expect((await write(a.owner,logs.PATCH,'changelogs',{id,status:'archived'})).status).toBe(200);
    expect((await write(a.admin,logs.PATCH,'changelogs',{id,status:'published'})).status).toBe(403);
    expect((await write(a.owner,logs.DELETE,`changelogs?id=${id}`,{},'DELETE')).status).toBe(200);
    const saved=await raw('changelogs',id);
    for(const key of ['createdAt','updatedAt','publishedAt','archivedAt','deletedAt'])expect(saved[key]).toMatch(iso);
    expect((await get(a.owner,logs.GET,'changelogs')).text).not.toContain(id);
    for(const action of ['changelogs.archived','changelogs.deleted']){
      const logged=await findMany<AuditLogDoc>('auditLogs',{action,entityId:id});
      expect(logged).toHaveLength(1);expect(logged[0].actorId).toBe(a.owner.id);
    }
  });
  it('paginates the entire audit including tied timestamps, in order, without leaking metadata to ordinary readers',async()=>{
    const at=new Date();
    for(let i=0;i<5;i++)await insertDoc<AuditLogDoc>('auditLogs',{_id:`tie-${i}`,action:'example',actorId:a.owner.id,entityType:'test',entityId:a.admin.id,metadata:{private:true},severity:'low',createdAt:at,impersonatedId:null,ip:null});
    const all:string[]=[];let cursor='';
    do{
      const r=await get(a.owner,audit,`audit?action=example&limit=2${cursor ? `&cursor=${cursor}`:''}`);
      expect(r.status).toBe(200);
      all.push(...(r.body.items as Row[]).map(item=>String(item.id)));
      cursor=String(r.body.nextCursor??'');
      expect(all.length).toBeLessThanOrEqual(5);
    }while(cursor);
    expect(all).toEqual(['tie-4','tie-3','tie-2','tie-1','tie-0']);
    const admin=await get(a.admin,audit,'audit?action=example');
    expect(admin.text).not.toMatch(/metadata|entityId|private/);
    expect((await get(a.admin,audit,'audit?action=permissions.override_set')).body.items).toEqual([]);
  });
});

describe('workflow precision, privacy and attribution',()=>{
  it('persists settings without rewriting a day or overwriting privacy, including stored UTC stamps and BSON cleanup keys',async()=>{
    const before=await raw('staffAccounts',a.admin.id);
    expect((await write(a.admin,privacy.PUT,'applications/privacy',{showHistory:true},'PUT')).status).toBe(200);
    expect((await get(a.admin,settings.GET,'settings')).body.dateFormat).toBe('MM-DD-YYYY');
    for(const dateFormat of ['DD-MM-YYYY','YYYY-MM-DD','MM-DD-YYYY']){
      expect((await write(a.admin,settings.PUT,'settings',{dateFormat},'PUT')).status).toBe(200);
      expect((await get(a.admin,settings.GET,'settings')).body.dateFormat).toBe(dateFormat);
      expect((await get(a.admin,privacy.GET,'applications/privacy')).body.showHistory).toBe(true);
      const persisted=await raw('staffAccounts',a.admin.id);
      expect(persisted.joinedAt).toBe(before.joinedAt);expect(persisted.createdAt).toBe(before.createdAt);
      expect(persisted.updatedAt).toMatch(iso);
      expect(persisted.lastLoginAt).toMatch(iso);
    }
    for(const invalid of [{dateFormat:'MM/DD/YYYY'},{applicationPrivacy:{showHistory:false}}])expect((await write(a.admin,settings.PUT,'settings',invalid,'PUT')).status).toBe(400);
    for(const name of ['staffSessions','rateLimitHits'] as const){
      const stored=await (await collection(name)).findOne({});
      expect(stored!.purgeAt).toBeInstanceOf(Date);
      expect(stored!.createdAt).toMatch(iso);expect(stored!.updatedAt).toMatch(iso);
      expect(stored![name==='staffSessions'?'absoluteExpiresAt':'expiresAt']).toMatch(iso);
    }
  });
  it('sorts timeless days across a year boundary, normalizes timed events and never shifts all-day values',async()=>{
    const create=(data:Row)=>write(a.mod,calendar.POST,'calendar-events',{type:'meeting',title:'Planning',allDay:true,...data},'POST');
    for(const start of ['2027-12-31','02-29-2027','2027-12-31T20:00:00Z'])expect((await create({start})).status).toBe(400);
    expect((await create({allDay:false,start:'2027-12-31T21:00:00'})).status).toBe(400);
    expect((await create({start:'01-01-2028',end:'12-31-2027'})).status).toBe(400);
    const tomorrow=await create({start:'01-01-2028'});
    const timed=await create({allDay:false,start:'2027-12-31T23:30:00-08:00'});
    const yesterday=await create({start:'12-31-2027',end:'01-01-2028'});
    for(const event of [tomorrow,timed,yesterday])expect(event.status).toBe(201);
    const list=await get(a.junior,calendar.GET,'calendar-events');
    expect((list.body.events as Row[]).map(e=>e.start)).toEqual(['12-31-2027','01-01-2028','2028-01-01T07:30:00.000Z']);
    const id=String((yesterday.body.event as Row).id);
    expect((await raw('calendarEvents',id)).startsAt).toBe('12-31-2027');
    expect((await write(a.junior,calendar.PATCH,'calendar-events',{id,action:'archive'})).status).toBe(403);
    expect((await write(a.mod,calendar.PATCH,'calendar-events',{id,action:'archive'})).status).toBe(200);
    expect((await write(a.mod,calendar.PATCH,'calendar-events',{id,action:'restore'})).status).toBe(403);
    expect((await write(a.senior,calendar.PATCH,'calendar-events',{id,action:'restore'})).status).toBe(200);
  });
  it('creates, duplicates, publishes and reviews the saved snapshot, not a later version, without source or IP metadata',async()=>{
    const form={title:'Application',versionLabel:'v1',description:'Join',questions:[{id:'when',prompt:'When?',required:true,type:'date'}],settings:{introMessage:'hi',confirmationMessage:'ok',allowMultipleSubmissions:false}};
    const post=(body:Row)=>write(a.admin,applications.POST,'applications',body,'POST');
    const patch=(body:Row)=>write(a.admin,applications.PATCH,'applications',body);
    expect((await post({action:'settings',open:true})).status).toBe(400);
    expect((await patch({action:'settings',open:true})).status).toBe(428);
    expect((await post({action:'create-form',...form,questions:[{type:'text',prompt:'Invalid',id:'x'}]})).status).toBe(400);
    const first=await post({action:'create-form',...form});
    expect(first.status).toBe(201);
    const id=(first.body.forms as Row[])[0].id;
    const copy=await post({action:'duplicate-form',id,versionLabel:'v2'});
    expect(copy.status).toBe(201);
    expect((copy.body.forms as Row[])).toHaveLength(2);
    expect((await patch({action:'activate',id})).status).toBe(428);
    for(const action of ['publish','activate'])expect((await patch({action,id})).status).toBe(200);
    expect((await patch({action:'settings',opensAt:'2026-01-01'})).status).toBe(400);
    expect((await patch({action:'settings',open:true})).status).toBe(200);
    const send=(when:string)=>call(submit,'POST','/api/public/applications',{body:{applicantName:'Sample',applicantEmail:'sample@example.test',answers:{when}}});
    expect((await send('2028-02-29')).status).toBe(400);
    const receipts=await Promise.all([send('02-29-2028'),send('02-29-2028')]);
    for(const receipt of receipts){expect(receipt.status).toBe(201);expect(receipt.text).toBe(receipts[0].text);}
    expect(await (await collection('applicationSubmissions')).countDocuments({applicantEmail:'sample@example.test'})).toBe(1);
    expect((await patch({action:'save-form',id,...form,title:'Changed'})).status).toBe(200);
    const stored=await (await collection('applicationSubmissions')).findOne({});
    expect(stored!.submittedAt).toMatch(iso);
    expect(stored!.answers.when).toBe('02-29-2028');
    const sid=String(stored!._id);
    await updateById('applicationSubmissions',sid,{ip:'192.0.2.44',sourceMetadata:{ip:'192.0.2.44'},'formSnapshot.sourceMetadata':{private:{ip:'192.0.2.44'}},'formSnapshot.questions.0.importMetadata':{ip:'192.0.2.44'},'answers.__internal':'192.0.2.44'});
    expect((await write(a.admin,submissions.PATCH,'applications/submissions',{id:sid,applicantStaffId:a.junior.id})).status).toBe(409);
    // Both sides of this local positive fixture intentionally identify the same synthetic applicant.
    await updateById('staffAccounts',a.admin.id,{email:'sample@example.test'});
    const review=await write(a.admin,submissions.PATCH,'applications/submissions',{id:sid,status:'accepted',applicantStaffId:a.admin.id});
    expect(review.status).toBe(200);expect(review.text).not.toContain('192.0.2.44');
    expect((review.body.submissions as Row[])[0]).toMatchObject({formSnapshot:{title:'Application'},reviewedAt:expect.stringMatching(iso),updatedBy:a.admin.id});
    // An obsolete staffId must not expose the response on a different member's self profile.
    await updateById('applicationSubmissions',sid,{staffId:a.junior.id});
    expect((await get(a.junior,history,`staff/${a.junior.id}/applications`,a.junior.id)).body.applications).toEqual([]);
    for(const actor of [a.junior,a.mod,a.senior,a.admin,a.owner]) {
      const reviewer=actor===a.admin||actor===a.owner;
      const response=await get(actor,submissions.GET,'applications/submissions?q=sample');
      expect(response.status).toBe(reviewer?200:403);expect(response.text).not.toContain('192.0.2.44');
      expect(response.text.includes('sample@example.test')).toBe(reviewer);
      const forms=await get(actor,applications.GET,'applications');
      expect(forms.status).toBe(await allowed(actor,'view:applications')?200:403);expect(forms.text).not.toContain('sample@example.test');
      const pref=await get(actor,privacy.GET,'applications/privacy');expect(pref.status).toBe(200);expect(pref.body.editable).toBe(await allowed(actor,'manage:application_privacy'));
      const mutation=await write(actor,submissions.PATCH,'applications/submissions',{id:sid,status:'accepted'});
      expect(mutation.status).toBe(reviewer?200:403);expect(mutation.text).not.toContain('192.0.2.44');
      for(const [handler,path] of [[search,'search?q=sample'],[summary,'dashboard/summary'],[notifications,'notifications']] as const){
        const result=await get(actor,handler,path);expect([200,403]).toContain(result.status);
        expect(result.text).not.toContain(sid);expect(result.text).not.toContain('192.0.2.44');
      }
      const other=await get(actor,history,`staff/${a.admin.id}/applications`,a.admin.id);
      expect(other.status).toBe(reviewer?200:403);expect(other.text).not.toContain('192.0.2.44');expect(other.text).not.toContain('sample@example.test');
    }
    expect((await change('senior_mod','view:application_submissions','allow','rank')).status).toBe(403);
    for(const actor of [a.junior,a.mod])expect((await change(actor.id,'view:application_submissions')).status).toBe(403);
    expect((await change(a.senior.id,'view:application_submissions')).status).toBe(200);
    expect((await get(a.senior,submissions.GET,'applications/submissions')).status).toBe(200);
    expect((await get(a.senior,history,`staff/${a.admin.id}/applications`,a.admin.id)).status).toBe(403);
    expect(await allowed(a.senior,'view:staff_applications_bypass')).toBe(false);
    expect((await change(a.senior.id,'view:application_submissions','deny')).status).toBe(200);
    expect((await get(a.senior,submissions.GET,'applications/submissions')).status).toBe(403);
    expect((await change(a.senior.id,'view:staff_applications')).status).toBe(200);
    const reader=await get(a.senior,history,`staff/${a.admin.id}/applications`,a.admin.id);
    expect(reader.text).not.toContain('192.0.2.44');expect(reader.text).toContain('02-29-2028');
    expect((await change(a.senior.id,'view:audit')).status).toBe(200);
    expect((await get(a.senior,audit,'audit?action=applications.submission_updated')).body.items).toEqual([]);
    expect((await write(a.admin,privacy.PUT,'applications/privacy',{showHistory:false},'PUT')).status).toBe(200);
    expect((await get(a.senior,history,`staff/${a.admin.id}/applications`,a.admin.id)).body.applications).toEqual([]);
    expect((await change(a.senior.id,'view:staff_applications_bypass')).status).toBe(200);
    expect((await get(a.senior,history,`staff/${a.admin.id}/applications`,a.admin.id)).text).toContain('02-29-2028');
    expect((await get(a.senior,submissions.GET,'applications/submissions')).status).toBe(403);
    const result=await get(a.owner,audit,'audit?action=applications.submission_updated');
    expect(result.body.items).toContainEqual(expect.objectContaining({actorId:a.admin.id,entityId:sid,metadata:expect.objectContaining({from:'new',to:'accepted'})}));
    expect(result.text).not.toContain('sample@example.test');
    expect((await patch({action:'archive',id})).status).toBe(200);expect((await send('01-01-2030')).status).toBe(404);
  });
  it('supports independent track/module patches, ordered omissions, later additions and reload',async()=>{
    const create=(body:Row)=>write(a.admin,catalog.POST,'training/catalog',body,'POST');
    const patch=(body:Row)=>write(a.admin,catalog.PATCH,'training/catalog',body);
    const track=(await create({entity:'track',title:'Modules',requirement:{kind:'rank',role:'junior_mod'},status:'published'})).body.track as Row;
    const trackId=track.id;
    expect((await patch({entity:'track',id:trackId,title:'Updated'})).body.track).toMatchObject({title:'Updated',requirement:track.requirement,status:'published'});
    const makeModule=async(title:string,status='published')=>(await create({entity:'module',trackId,title,status,durationMinutes:10})).body.module as Row;
    const one=await makeModule('one'),two=await makeModule('two'),draft=await makeModule('draft','draft');
    for(const invalid of [{},{title:''},{order:-1},{status:'invalid'},{unexpected:'?'},{durationMinutes:10000}])expect((await patch({entity:'module',id:one.id,...invalid})).status).toBe(400);
    const edit=await patch({entity:'module',id:one.id,description:'Description only'});
    expect(edit.body.module).toMatchObject({description:'Description only',status:'published',durationMinutes:10,title:'one'});
    const reorder=(ids:unknown[])=>patch({entity:'module-order',trackId,ids});
    expect((await reorder([two.id,one.id])).status).toBe(200);
    expect((await reorder([one.id,'unknown'])).status).toBe(404);
    expect((await reorder([one.id,one.id])).status).toBe(400);
    const later=await makeModule('later');
    const reload=async()=>((await get(a.admin,catalog.GET,'training/catalog?view=builder')).body.tracks as Row[])[0].modules as Row[];
    const modules=await reload();
    expect(modules.map(m=>m.id)).toEqual([two.id,one.id,draft.id,later.id]);
    expect(modules.map(m=>m.order)).toEqual([0,1,2,3]);
    expect((await patch({entity:'module',id:draft.id,status:'published'})).status).toBe(200);
    expect((await reload()).map(m=>m.id)).toEqual(modules.map(m=>m.id));
  });
});
