/** RFC 8785 uses ECMAScript number rendering and UTF-16 key ordering. */
export function canonicalize(value: unknown): string {
  const ancestors = new Set<object>();
  function visit(v: unknown, depth: number): string {
    if (depth > 256) throw new Error('JSON nesting limit exceeded');
    if (v === null) return 'null';
    if (typeof v === 'string') { assertUnicode(v); return JSON.stringify(v); }
    if (typeof v === 'boolean') return String(v);
    if (typeof v === 'number' && Number.isFinite(v)) return JSON.stringify(v);
    if (!v || typeof v !== 'object' || ancestors.has(v)) throw new Error('Not a finite JSON value');
    if (!Array.isArray(v) && ![Object.prototype,null].includes(Object.getPrototypeOf(v))) throw new Error('Not a JSON object');
    ancestors.add(v);
    try {
      if (Array.isArray(v)) return '['+Array.from(v,item=>visit(item,depth+1)).join(',')+']';
      return '{'+Object.keys(v).sort().map(key=>{assertUnicode(key);return JSON.stringify(key)+':'+visit((v as Record<string,unknown>)[key],depth+1);}).join(',')+'}';
    } finally { ancestors.delete(v); }
  }
  return visit(value,0);
}

function assertUnicode(s: string): void {
  for(let i=0;i<s.length;i++){
    const c=s.charCodeAt(i);
    if(c>=0xd800&&c<=0xdbff){const next=s.charCodeAt(++i);if(!(next>=0xdc00&&next<=0xdfff))throw new Error('Invalid Unicode surrogate');}
    else if(c>=0xdc00&&c<=0xdfff)throw new Error('Invalid Unicode surrogate');
  }
}

/** JSON.parse alone cannot detect duplicate object keys. */
export function parseStrictJSON(input: string | Uint8Array): unknown {
  const raw=typeof input==='string'?input:new TextDecoder('utf-8',{fatal:true}).decode(input);
  let at=0;
  const whitespace=()=>{while(at<raw.length&&/[\x20\t\r\n]/.test(raw[at]))at++;};
  function string():string {
    const start=at++;
    while(at<raw.length){const c=raw[at++];if(c==='\\'){at++;continue;}if(c==='"'){const s=JSON.parse(raw.slice(start,at)) as string;assertUnicode(s);return s;}}
    throw new Error('Unterminated JSON string');
  }
  function value(depth:number):unknown {
    if(depth>256)throw new Error('JSON nesting limit exceeded');
    whitespace(); const c=raw[at];
    if(c==='"')return string();
    if(c==='{'||c==='['){
      const object=c==='{',end=object?'}':']';at++;whitespace();
      const obj:Record<string,unknown>=Object.create(null),array:unknown[]=[];
      if(raw[at]===end){at++;return object?obj:array;}
      while(at<raw.length){
        if(object){
          if(raw[at]!=='"')throw new Error('JSON object key required');
          const key=string();if(Object.hasOwn(obj,key))throw new Error('Duplicate JSON key');
          whitespace();if(raw[at++]!==':')throw new Error('JSON colon required');
          obj[key]=value(depth+1);
        }else array.push(value(depth+1));
        whitespace();if(raw[at]===end){at++;return object?obj:array;}
        if(raw[at++]!==',')throw new Error('JSON comma required');whitespace();
      }
      throw new Error('Unterminated JSON container');
    }
    const token=raw.slice(at).match(/^(?:null|true|false|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/)?.[0];
    if(!token)throw new Error('Invalid JSON value');at+=token.length;
    const parsed:unknown=JSON.parse(token);
    if(typeof parsed==='number'&&!Number.isFinite(parsed))throw new Error('Non-finite JSON number');
    return parsed;
  }
  const result=value(0);whitespace();if(at!==raw.length)throw new Error('Trailing JSON content');return result;
}
