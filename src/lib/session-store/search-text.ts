/** Trusted SQL column names only; shared by live indexing and rebuilds. */
export function searchTextSql(column: 'message_json' | 'new.message_json'): string {
  return `CASE json_type(${column}, '$.content')
    WHEN 'text' THEN json_extract(${column}, '$.content')
    WHEN 'array' THEN COALESCE((SELECT group_concat(json_extract(block.value, '$.text'), char(10))
      FROM json_each(${column}, '$.content') block
      WHERE json_extract(block.value, '$.type')='text'
        AND json_type(block.value, '$.text')='text'), '')
    ELSE '' END`;
}
