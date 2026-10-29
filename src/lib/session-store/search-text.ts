/** Trusted SQL column names only; shared by live indexing and rebuilds. */
export function searchTextSql(column: 'message_json' | 'new.message_json'): string {
  const content = `json_extract(${column}, '$.content')`;
  // json_extract returns native arrays and JSON-encoded array strings as JSON
  // text. Guard JSON parsing so ordinary prose remains valid input.
  return `CASE WHEN (CASE WHEN json_valid(${content}) THEN json_type(${content})='array' ELSE 0 END)
    THEN COALESCE((SELECT group_concat(CASE WHEN block.type='object' THEN
      CASE WHEN json_extract(block.value, '$.type')='text' AND json_type(block.value, '$.text')='text'
      THEN json_extract(block.value, '$.text') END END, char(10))
      FROM json_each(${content}) block), '')
    ELSE CASE WHEN json_type(${column}, '$.content')='text' THEN ${content} ELSE '' END END`;
}
