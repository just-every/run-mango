import {graphSchema} from '../flows/graph';
import type {Platform} from '@/core/shared/platform';
import {authoredBody,htmlToText,normalizeAuthoredContent} from './authoring-content';
import {readEmailBlocks,writeEmailBlocks} from './email-blocks';
import {draftPlacementPositions} from './reusable-block-draft-guard';
import {blockKey,reusableBlock,replacePlacedBlocks,ReusableBlockError,type PlacementTarget,type ReusableBlock} from './reusable-block-model';
import {checkReusableSize,readReusableTarget,targetSnapshot,targetSnapshotGuard,targetWrites,type ReusableTarget} from './reusable-block-targets';
import {copyReusableRevision} from './reusable-block-copy';
import {demoLinkOrigin} from '@/core/features/bootstrap/demo-links';
type LibraryRow={id:string;name:string;block_json:string;version:number};
type Use={id:string;block_id:string;target_kind:PlacementTarget['kind'];target_id:string;node_id:string;position:number;block_json:string;replacement_revision_id:string|null};
const entry=(row:LibraryRow)=>({id:row.id,name:row.name,version:row.version,block:JSON.parse(row.block_json) as ReusableBlock});
const quote=(value:string)=>"'"+value.replaceAll("'","''")+"'";
export function reusableBlockService(platform:Platform){
  const db=platform.database.$client;
  const read=(id:string)=>db.prepare('SELECT id,name,block_json,version FROM reusable_email_blocks WHERE id=?').bind(id).first<LibraryRow>();
  const tokenGuard=(id:string,token:string)=>`EXISTS(SELECT 1 FROM reusable_email_blocks WHERE id=${quote(id)} AND edit_token=${quote(token)})`;
  return {
    async list(){return {blocks:(await db.prepare('SELECT id,name,block_json,version FROM reusable_email_blocks ORDER BY name,id').all<LibraryRow>()).results.map(entry)};},
    async create(name:string,value:unknown,actor:string){
      const block=reusableBlock(value,demoLinkOrigin(platform.config)),id=crypto.randomUUID(),now=Date.now();
      await db.batch([db.prepare('INSERT INTO reusable_email_blocks(id,name,block_json,version,edit_token,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,1,?,?,?,?,?)').bind(id,name,blockKey(block),crypto.randomUUID(),actor,actor,now,now),
        db.prepare("INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at) VALUES(?,?,'reusable-email-block',?,'reusable-block.created','operator',?,'{}',?,?)").bind(crypto.randomUUID(),crypto.randomUUID(),id,actor,now,now)]);
      return entry((await read(id))!);
    },
    async place(id: string, version: number, target: PlacementTarget, actor: string, body?: string, savedAt?: number) {
      const source = await read(id);
      if (!source || source.version !== version) throw new ReusableBlockError('This reusable block changed. Reload the library before placing it.');
      const value = await readReusableTarget(platform, target);
      // Appending to the stored body needs no editor snapshot. A supplied
      // body must be based on this exact save, even on the same revision ID.
      const stale = {error: 'stale_revision', detail: 'The saved draft changed. Compare your edits before inserting the block.'};
      if (target.kind === 'campaign') {
        if ((body !== undefined || savedAt !== undefined) && (savedAt !== value.stamp || value.row.state !== 'draft')) return stale;
        if (value.row.state !== 'draft') throw new ReusableBlockError('Approved revisions are immutable. Open a draft before placing a reusable block.');
      }

      const blocks = readEmailBlocks(authoredBody(body ?? value.body));
      let position = blocks.length;
      blocks.push({id: crypto.randomUUID(), ...JSON.parse(source.block_json)});
      const content = normalizeAuthoredContent({emailBody: writeEmailBlocks(blocks)});
      const operation = crypto.randomUUID(), guard = tokenGuard(id, operation);
      const moves: D1PreparedStatement[] = [];
      if (target.kind === 'campaign') {
        if (content.emailText !== value.row.email_text && htmlToText(value.body) !== value.row.email_text) {
          return {error: 'separate_plain_text', detail: 'This draft has separate plain text. Compare it and save the full draft before inserting a block.'};
        }
        // Don't validate old HTML against a concurrent writer's new links.
        // The batch below will refuse a changed revision before any writes.
        const {results: uses} = await db.prepare(`SELECT p.id,p.position,p.block_json FROM reusable_email_block_placements p
          JOIN campaign_revisions r ON r.id=p.target_id
          WHERE p.target_kind='campaign' AND r.id=? AND r.updated_at=? ORDER BY p.position`)
          .bind(target.id, value.stamp).all<Pick<Use, 'id' | 'position' | 'block_json'>>();
        const placement = draftPlacementPositions(uses, content.emailBody!, position, source.block_json);
        position = placement.position;
        if (placement.moves.length) {
          // Move out of the unique position range first, including for swaps.
          const offset = Math.max(position, uses.at(-1)!.position) + 1;
          const json = JSON.stringify(placement.moves);
          moves.push(db.prepare(`UPDATE reusable_email_block_placements SET position=position+?
            WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?)) AND ${guard}`).bind(offset, json),
            db.prepare(`UPDATE reusable_email_block_placements AS p SET position=json_extract(m.value,'$.position')
              FROM json_each(?) AS m WHERE p.id=json_extract(m.value,'$.id') AND ${guard}`).bind(json));
        }
      }

      await checkReusableSize(platform, value, content);
      const now = Date.now();
      const result = await db.batch([
        db.prepare(`UPDATE reusable_email_blocks SET edit_token=? WHERE id=? AND version=? AND ${targetSnapshotGuard}`)
          .bind(operation, id, version, JSON.stringify([targetSnapshot(value)])),
        ...targetWrites(platform, value, content, guard, actor, now),
        ...moves,
        db.prepare(`INSERT INTO reusable_email_block_placements(id,block_id,target_kind,target_id,node_id,position,block_json)
          SELECT ?,?,?,?,?,?,? WHERE ${guard}`).bind(crypto.randomUUID(), id, target.kind, target.id, target.nodeId, position, source.block_json),
      ]);
      if (!result[0].meta.changes) {
        if (target.kind === 'campaign' && savedAt !== undefined) return stale;
        throw new ReusableBlockError('The draft or reusable block changed. Reload before placing it.');
      }
      // Match targetWrites' MAX(updated_at+1, ?) without a later, racy read.
      return {emailBody: content.emailBody!, target,
        ...(target.kind === 'campaign' ? {savedAt: Math.max(Number(value.stamp) + 1, now)} : {})};
    },
    async detach(id:string,target:PlacementTarget,actor:string){
      if(target.kind==='campaign'){
        const value=await readReusableTarget(platform,target);if(value.row.state!=='draft')throw new ReusableBlockError('Only editable drafts can detach a reusable block.');
      }
      const now=Date.now(),editable=target.kind==='campaign'?`EXISTS(SELECT 1 FROM campaign_revisions WHERE id=${quote(target.id)} AND state='draft')`:'1';
      await db.batch([db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at) SELECT ?,?,'reusable-email-block',?,'reusable-block.detached','operator',?,?,?,? WHERE ${editable}`).bind(crypto.randomUUID(),crypto.randomUUID(),id,actor,JSON.stringify(target),now,now),
        db.prepare(`DELETE FROM reusable_email_block_placements WHERE block_id=? AND target_kind=? AND target_id=? AND node_id=? AND ${editable}`).bind(id,target.kind,target.id,target.nodeId)]);
      return {kind:'independent-copy'};
    },
    async update(id:string,version:number,name:string,value:unknown,actor:string){
      const source=await read(id);if(!source||source.version!==version)throw new ReusableBlockError('This reusable block changed. Reload the library before editing it.');
      const next=reusableBlock(value,demoLinkOrigin(platform.config)),json=blockKey(next),uses=(await db.prepare('SELECT * FROM reusable_email_block_placements WHERE block_id=? ORDER BY target_kind,target_id,node_id,position').bind(id).all<Use>()).results;
      const groups=new Map<string,Use[]>();
      for(const use of uses){const key=JSON.stringify([use.target_kind,use.target_id,use.node_id]);groups.set(key,[...(groups.get(key)??[]),use]);}
      const targets=await Promise.all([...groups.values()].map(async uses=>({uses,value:await readReusableTarget(platform,{kind:uses[0].target_kind,id:uses[0].target_id,nodeId:uses[0].node_id})})));
      const now=Date.now(),operation=crypto.randomUUID(),guard=tokenGuard(id,operation),writes:D1PreparedStatement[]=[],created:Array<{campaignId:string;revisionId:string}>=[];
      const flows=new Map<string,{value:ReusableTarget;graph:any}>();
      for(const group of targets){
        const {value,uses:placements}=group;
        if(value.target.kind==='campaign'&&!['draft','approved'].includes(value.row.state))continue;
        if(value.target.kind==='campaign'&&value.row.state==='approved'){
          const linkedDraft=targets.find(other=>other.value.target.kind==='campaign'&&other.value.row.state==='draft'&&other.value.row.campaign_id===value.row.campaign_id);
          const active=await db.prepare('SELECT active_revision_id FROM campaigns WHERE id=?').bind(value.row.campaign_id).first<{active_revision_id:string}>();
          if(active?.active_revision_id!==value.target.id||linkedDraft)continue;
          const pending=await db.prepare("SELECT id FROM campaign_revisions WHERE campaign_id=? AND state='draft'").bind(value.row.campaign_id).first();
          if(pending)throw new ReusableBlockError('This approved campaign already has an independent draft. Review that draft before editing its reusable source.');
          const changed=replacePlacedBlocks(value.body,placements,next);await checkReusableSize(platform,value,changed.content);
          const copy=await copyReusableRevision(platform,value,changed.content,id,json,guard,actor,now);writes.push(...copy.writes);created.push({campaignId:copy.campaignId,revisionId:copy.id});
          continue;
        }
        const changed=replacePlacedBlocks(value.body,placements,next);await checkReusableSize(platform,value,changed.content);
        if(value.target.kind==='flow'){
          const flow=flows.get(value.target.id)??{value,graph:structuredClone(value.container)},node=flow.graph.nodes.find((node:any)=>node.id===value.target.nodeId);
          node.email.html=changed.content.emailBody;node.email.text=changed.content.emailText;flows.set(value.target.id,flow);
        }else writes.push(...targetWrites(platform,value,changed.content,guard,actor,now,true));
        for(const [index,use] of placements.entries())writes.push(db.prepare(`UPDATE reusable_email_block_placements SET position=?,block_json=? WHERE id=? AND ${guard}`).bind(changed.positions[index],json,use.id));
      }
      for(const flow of flows.values())writes.push(db.prepare(`UPDATE flow_draft_revisions SET graph_json=? WHERE id=? AND ${guard}`).bind(JSON.stringify(graphSchema.parse(flow.graph)),flow.value.target.id));
      // Both the target snapshots and the complete placement set are fenced in
      // the source CAS. D1 executes this and every dependent write atomically.
      const useGuard=`(SELECT COUNT(*) FROM reusable_email_block_placements WHERE block_id=?)=? AND NOT EXISTS(SELECT 1 FROM json_each(?) p WHERE NOT EXISTS(SELECT 1 FROM reusable_email_block_placements u WHERE u.id=json_extract(p.value,'$.id') AND u.block_json=json_extract(p.value,'$.block_json') AND u.position=json_extract(p.value,'$.position'))) `;
      const first=db.prepare(`UPDATE reusable_email_blocks SET name=?,block_json=?,version=version+1,edit_token=?,updated_by=?,updated_at=MAX(updated_at+1,?) WHERE id=? AND version=? AND ${targetSnapshotGuard} AND ${useGuard}`).bind(name,json,operation,actor,now,id,version,JSON.stringify(targets.map(group=>targetSnapshot(group.value))),id,uses.length,JSON.stringify(uses));
      writes.push(db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at) SELECT ?,?,'reusable-email-block',?,'reusable-block.updated','operator',?,?,?,? WHERE ${guard}`).bind(operation,operation,id,actor,JSON.stringify({placements:uses.length,draftRevisions:created}),now,now));
      const result=await db.batch([first,...writes]);if(!result[0].meta.changes)throw new ReusableBlockError('A linked draft or reusable block changed. Reload and review it before editing the reusable source.');
      return {...entry((await read(id))!),draftRevisions:created,updatedTargets:targets.length};
    },
  };
}
