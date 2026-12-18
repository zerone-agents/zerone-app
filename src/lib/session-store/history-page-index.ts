import type Database from 'better-sqlite3';
import type { MessageRecord } from '@zerone-agent/agent-sdk/store';
import { orderHistoryForDisplay, projectHistory } from './history';
import { readInlineCompactRecordIds } from './history-compaction';

interface IndexRow {
  record_id:string; message_id:string; kind:MessageRecord['kind']; created_at:string; timestamp:string|null;
  role:MessageRecord['message']['role']; tool_result_only:number; hidden:number|null; visible_summary:number;
}

/** Read only ordering/grouping metadata into JS. Bodies are loaded for the page. */
export function indexHistoryPage(db:Database.Database,sid:string,bid:string) {
  const rows=db.prepare(`SELECT r.record_id,r.message_id,r.kind,r.created_at,
    json_extract(r.message_json,'$.timestamp') AS timestamp,
    json_extract(r.message_json,'$.role') AS role,
    CASE WHEN json_type(r.message_json,'$.content')='array'
      AND json_array_length(r.message_json,'$.content')>0 THEN
      NOT EXISTS (SELECT 1 FROM json_each(r.message_json,'$.content') b
        WHERE CASE WHEN b.type='object' THEN coalesce(json_extract(b.value,'$.type'),'') ELSE '' END <> 'tool_result')
      ELSE 0 END AS tool_result_only,
    json_extract(a.attributes_json,'$.hidden') AS hidden,
    EXISTS (SELECT 1 FROM sdk_summary_records s WHERE s.record_id=r.record_id) AS visible_summary
    FROM sdk_branch_records l JOIN sdk_message_records r ON r.record_id=l.record_id
    LEFT JOIN message_annotations a ON a.session_id=l.session_id AND a.branch_id=l.branch_id
      AND a.message_id=r.message_id AND a.record_id=r.record_id AND a.block_id=''
    WHERE l.session_id=? AND l.branch_id=? ORDER BY l.ordinal`).all(sid,bid) as IndexRow[];
  const byId=new Map(rows.map(row=>[row.record_id,row]));
  const effectiveIds=db.prepare('SELECT record_id FROM sdk_branch_effective WHERE session_id=? AND branch_id=? ORDER BY ordinal').pluck().all(sid,bid) as string[];
  const effective=new Map(effectiveIds.map(id=>{
    const row=byId.get(id);if(!row)throw new Error(`Effective history record missing: ${id}`);
    return [row.message_id,row];
  }));
  const seen=new Set<string>();
  const shells:MessageRecord[]=[];
  for(const original of rows) {
    let row=original;
    if(original.kind!=='summary') {
      if(seen.has(original.message_id))continue;
      seen.add(original.message_id);
      const current=effective.get(original.message_id);if(!current)continue;
      row=current;
    }
    if(row.hidden || (row.kind==='summary'&&!row.visible_summary))continue;
    shells.push({recordId:row.record_id,messageId:row.message_id,kind:row.kind,actor:{kind:'main'},createdAt:original.created_at,
      message:{id:row.message_id,role:row.role,timestamp:original.timestamp??undefined,content:row.tool_result_only?[{type:'tool_result',tool_use_id:'index',content:''}]:''}});
  }
  const ordered=orderHistoryForDisplay(shells);
  const timestamps=new Map(ordered.map(record=>[record.recordId,record.createdAt]));
  const inlineSummaryIds=readInlineCompactRecordIds(db,sid,bid);
  return {groups:projectHistory(sid,bid,ordered,inlineSummaryIds),timestamps,inlineSummaryIds,branchRecords:byId};
}
