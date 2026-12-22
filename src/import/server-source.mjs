// The only interpolated identifiers come from the current server catalog.
// Values are parameters. No user SQL, connection strings or saved logins.
import pg from 'pg'
import mysql from 'mysql2/promise'
import {createHash} from 'node:crypto'

export async function serverSource(config,o,{ensure,projection,collector}){
  const postgres=config.engine==='postgres'
  const mark=postgres?'"':'`'
  const ident=s=>mark+s.replaceAll(mark,mark+mark)+mark
  const label=postgres?'PostgreSQL':'MySQL'
  const {host,port,user,password,database,schema,ca}=config
  const ssl={rejectUnauthorized:true,...(ca?{ca}:{})}
  let db
  try{
    if(postgres){
      db=new pg.Client({host,port,user,password,database,ssl,connectionTimeoutMillis:8000,statement_timeout:10000,
        query_timeout:12000,types:{getTypeParser:()=>value=>value},application_name:'Hearth read-only import'})
      await db.connect()
    }else{
      db=await mysql.createConnection({host,port,user,password,database,ssl:{...ssl,verifyIdentity:true},
        connectTimeout:8000,rowsAsArray:true,dateStrings:true,supportBigNumbers:true,bigNumberStrings:true,
        multipleStatements:false,flags:'-LOCAL_FILES',charset:'UTF8MB4_UNICODE_CI'})
    }
    const rows=async(text,values=[])=>postgres?(await db.query({text,values,rowMode:'array'})).rows:
      values.length?(await db.execute(text,values))[0]:(await db.query(text))[0]
    if(postgres){
      await rows('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      await rows('SET LOCAL search_path TO pg_catalog')
      await rows("SET LOCAL TIME ZONE 'UTC'")
      ensure((await rows('SHOW transaction_read_only'))[0][0]==='on','The database did not enter read-only mode.')
    }else{
      await rows("SET SESSION time_zone = '+00:00'")
      await rows('SET SESSION MAX_EXECUTION_TIME=10000')
      await rows('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      await rows('SET SESSION TRANSACTION READ ONLY')
      ensure(Number((await rows('SELECT @@session.transaction_read_only'))[0][0])===1,'The server did not confirm read-only access.')
      await rows('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY')
    }
    const namespace=postgres?schema:database
    const available=postgres?await rows(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 AND c.relkind='r' AND NOT c.relispartition AND has_table_privilege(c.oid,'SELECT')
      ORDER BY c.relname LIMIT 257`,[namespace]):
      await rows("SELECT table_name FROM information_schema.tables WHERE BINARY table_schema=BINARY ? AND table_type='BASE TABLE' AND engine='InnoDB' ORDER BY table_name LIMIT 257",[namespace])
    const tables=available.map(row=>row[0])
    ensure(tables.length>0&&tables.length<=256,'Choose a schema with 1–256 readable ordinary tables.')
    if(!o.table){
      ensure(!o.columns,'Choose a table before previewing data.')
      return {path:label,token:'',tables,fields:[],count:0}
    }
    const table=o.table
    ensure(tables.includes(table),'Table unavailable. Refresh and choose a table again.')
    const raw=await rows(postgres?
      `SELECT column_name,data_type,is_generated FROM information_schema.columns
        WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position LIMIT 513`:
      `SELECT column_name,data_type,extra FROM information_schema.columns
        WHERE BINARY table_schema=BINARY ? AND BINARY table_name=BINARY ? ORDER BY ordinal_position LIMIT 513`,[namespace,table])
    const allowed=/^(?:bool(?:ean)?|tinyint|smallint|mediumint|int|integer|bigint|numeric|decimal|real|double(?: precision)?|float|char(?:acter)?|varchar|character varying|tinytext|text|mediumtext|longtext|uuid|date|datetime|time(?:stamp)?(?: with(?:out)? time zone)?|year|enum)$/i
    const fields=raw.map(([name,type,extra])=>({name,type,blocked:!allowed.test(type)||/^(ALWAYS)$|(?:STORED|VIRTUAL) GENERATED/i.test(extra)}))
    const pk=await rows(postgres?
      `SELECT a.attname FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace
        CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(num,pos)
        JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.num
        WHERE n.nspname=$1 AND c.relname=$2 AND i.indisprimary AND i.indisvalid
          AND k.pos<=i.indnkeyatts ORDER BY k.pos`:
      `SELECT column_name FROM information_schema.key_column_usage WHERE BINARY table_schema=BINARY ? AND BINARY table_name=BINARY ?
        AND constraint_name='PRIMARY' ORDER BY ordinal_position`,[namespace,table])
    const keys=pk.map(r=>r[0])
    const from=' FROM '+(postgres?'ONLY ':'')+ident(namespace)+'.'+ident(table)
    const problem=!keys.length?'Choose another table. A primary key is required for stable row order.':
      fields.length>512?'Choose a table with at most 512 fields.':''
    const count=problem?0:Number((await rows('SELECT COUNT(*)'+from))[0][0])
    ensure(Number.isSafeInteger(count)&&count>=0,'The table has too many records.')
    const token=createHash('sha256').update(JSON.stringify([label,namespace,table,raw,keys,count])).digest('hex')
    ensure(!o.columns||(!problem&&o.token===token),'Table changed. Refresh the source and review it again.')
    const result={path:label,token,tables,table,fields:problem?[]:fields,count,order:'primary key',problem}
    if(problem)return result
    const range=projection(fields,count)
    if(!range)return result
    const windowSize=range.end-range.start
    ensure(Number.isSafeInteger(windowSize)&&windowSize>0&&windowSize<=o.limit&&o.limit<=10000&&o.limit*range.chosen.length<=100000,'Choose at most 10,000 rows or 100,000 cells for a server import.')
    const sink=collector(range)
    const selection=range.chosen.map(f=>{
      const s=postgres?ident(f.name)+'::text':'CAST('+ident(f.name)+' AS CHAR CHARACTER SET utf8mb4)'
      return 'LEFT('+s+',262145)'
    })
    // Execute one ordered projection. Streaming avoids repeating OFFSET
    // work and never buffers a complete server response before checking limits.
    // Bind order to primary key values even for a projection that excludes the
    // key. The utility process hashes them separately and never returns them.
    const identity=keys.map(key=>postgres?ident(key)+'::text':'HEX(CAST('+ident(key)+' AS BINARY))')
    const sql='SELECT '+selection.concat(identity).join(',')+from+' AS hearth_src ORDER BY '+keys.map(k=>'hearth_src.'+ident(k)).join(',')+
      ' LIMIT '+(range.end-range.start)+' OFFSET '+range.start
    await new Promise((resolve,reject)=>{
      const query=postgres?new pg.Query({text:sql,rowMode:'array'}):db.connection.query(sql)
      let failure
      query.on(postgres?'row':'result',row=>{
        if(failure)return
        try{
          const keys=row.splice(range.chosen.length)
          sink.accept(row,keys)
        }catch(error){failure=error}
      })
      query.once('error',reject)
      query.once('end',()=>failure?reject(failure):resolve())
      if(postgres)db.query(query)
    })
    return Object.assign(result,sink.finish())
  }finally{
    if(db){
      try{await db.query('ROLLBACK')}catch{}
      try{await db.end()}catch{}
    }
  }
}
