// These operations consume a single, already-authorized M2 row projection.
const id={type:'string',minLength:1,maxLength:128};
const count=maximum=>({type:'integer',minimum:1,maximum});
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const measure={grantId:id,measure:id};
const schema={
  summarize_distribution:object(measure),
  inspect_data_quality:object({grantId:id}),
  find_duplicate_keys:object({grantId:id,columns:{type:'array',minItems:1,maxItems:4,items:id}}),
  column_frequencies:object({grantId:id,column:id,limit:count(50)}),
  rank_rows:object({...measure,direction:{enum:['ascending','descending']},limit:count(50)}),
  compare_segments:object({...measure,group:id}),
  summarize_pivot:object({...measure,group:id,split:id}),
};
const descriptions={
  summarize_distribution:'Summarize a complete approved numeric measure with exact decimal total, rounded mean, median, extrema and units.',
  inspect_data_quality:'Count blanks, distinct values, type exceptions and duplicate rows in approved cells.',
  find_duplicate_keys:'Find repeated literal nonblank key combinations, with up to 50 groups and 20 example row references each.',
  column_frequencies:'Count literal values in an approved column, including blanks, ordered by frequency (up to 50).',
  rank_rows:'Return up to 50 approved row references ordered by exact numeric measure, with units.',
  compare_segments:'Compute exact decimal totals by literal values in one approved column, up to 50 segments.',
  summarize_pivot:'Compute exact decimal totals by pairs of literal approved column values, up to 100 populated cells.',
};
const tools=Object.keys(schema).map(name=>({name,description:descriptions[name],inputSchema:schema[name]}));
const refusal=detail=>Error('M3_DATA: '+detail);
function column(table,id){
  const index=table.columns.findIndex(c=>c.id===id);
  if(index<0)throw refusal('Choose an approved column.');
  return index;
}
function groups(table,indices,max){
  const grouped=new Map();
  for(const row of table.rows){
    const values=indices.map(index=>row.cells[index]);
    const key=JSON.stringify(values);
    const current=grouped.get(key);
    if(current)current.rows.push(row);
    else grouped.set(key,{values,rows:[row]});
    if(grouped.size>max)throw refusal(`Choose a scope with no more than ${max} distinct combinations.`);
  }
  return [...grouped.values()];
}
function visibleValues(values){
  if(values.some(value=>value.length>512))throw refusal('Choose grouping values no longer than 512 characters.');
  return values;
}
const byCount=(left,right)=>right.rows.length-left.rows.length;
function duplicates(table,indices){
  let blankRows=0;
  const candidates=table.rows.filter(row=>{
    const hasBlank=indices.some(index=>!row.cells[index].trim());
    if(hasBlank)blankRows++;
    return !hasBlank;
  });
  const repeated=groups({...table,rows:candidates},indices,5000).filter(group=>group.rows.length>1).sort(byCount);
  return {coverage:table.rows.length,blankRows,duplicateGroups:repeated.length,
    duplicateRows:repeated.reduce((sum,group)=>sum+group.rows.length,0),
    groups:repeated.slice(0,50).map(group=>({values:visibleValues(group.values),count:group.rows.length,
      rowIds:group.rows.slice(0,20).map(row=>row.id)}))};
}
function dataTable(table,rows=table.rows){
  const field=value=>({value,from:0,to:0,quoted:false});
  return {delimiter:',',header:table.columns.map(c=>field(c.label)),rows:rows.map(row=>row.cells.map(field))};
}
// Vetted exact totals return canonical decimal strings. Compare these strings
// as decimals without coercing through binary floating point or equalizing
// distinct source values at large magnitudes.
function decimalOrder(left,right){
  const negativeLeft=left.startsWith('-'),negativeRight=right.startsWith('-');
  if(negativeLeft!==negativeRight)return negativeLeft?-1:1;
  const [wholeLeft,fractionLeft='']=left.replace(/^-/,'').split('.');
  const [wholeRight,fractionRight='']=right.replace(/^-/,'').split('.');
  const width=Math.max(fractionLeft.length,fractionRight.length);
  const a=wholeLeft+fractionLeft.padEnd(width,'0');
  const b=wholeRight+fractionRight.padEnd(width,'0');
  const compare=wholeLeft.length-wholeRight.length||(a<b?-1:a>b?1:0);
  return negativeLeft?-compare:compare;
}
function quality(dataOperation,table){
  const profile=dataOperation('describe_table',table);
  return {coverage:profile.coverage,duplicateRows:profile.duplicateRows,duplicateExamples:profile.duplicateExamples,
    columns:profile.columns.map(({id,label,type,blanks,distinct,exceptions,blankExamples,exceptionExamples})=>
      ({id,label,type,blanks,distinct,exceptions,blankExamples,exceptionExamples}))};
}
function run(name,input,table){
  // Load the engine only in the native execution path, not during discovery.
  const {dataOperation,exactAnalysisTotal,exactAnalysisStatistics}=require('./agent-data.bundle.cjs');
  const coverage=table.rows.length;
  if(name==='inspect_data_quality')return quality(dataOperation,table);
  if(name==='find_duplicate_keys'){
    const indices=input.columns.map(id=>column(table,id));
    if(new Set(indices).size!==indices.length)throw refusal('Choose distinct key columns.');
    return {...duplicates(table,indices),columns:input.columns};
  }
  if(name==='column_frequencies'){
    const frequencies=groups(table,[column(table,input.column)],5000).sort(byCount);
    return {coverage,column:input.column,distinct:frequencies.length,
      frequencies:frequencies.slice(0,input.limit).map(group=>({value:visibleValues(group.values)[0],count:group.rows.length}))};
  }
  if(!['summarize_distribution','rank_rows','compare_segments','summarize_pivot'].includes(name))throw refusal('Unknown data operation.');
  const index=column(table,input.measure);
  // Validate completeness and units for the entire approved scope first. A
  // successful subgroup total alone would hide inconsistent source units.
  const {units}=dataOperation('aggregate_rows',table,{measure:input.measure});
  const source=dataTable(table);
  if(name==='summarize_distribution'){
    const {total,mean,median,min,max}=exactAnalysisStatistics(source,index,true);
    return {coverage,measure:input.measure,units,total,mean,median,min,max,
      meanRounding:'Half away from zero at two decimal places or source precision, whichever is greater.'};
  }
  if(name==='rank_rows'){
    const order=input.direction==='ascending'?1:-1;
    // Each exact total is a single validated source row. Only its numeric
    // cell is read by the exact arithmetic function; no per-row profile.
    const ranked=source.rows.map((row,i)=>({rowId:table.rows[i].id,
      value:exactAnalysisTotal({...source,rows:[row]},index)}));
    ranked.sort((a,b)=>order*decimalOrder(a.value,b.value));
    return {coverage,measure:input.measure,units,direction:input.direction,rows:ranked.slice(0,input.limit)};
  }
  const indices=[column(table,input.group)];
  if(name==='summarize_pivot')indices.push(column(table,input.split));
  if(indices.includes(index)||new Set(indices).size!==indices.length)throw refusal('Choose distinct measure and grouping columns.');
  const cells=groups(table,indices,name==='summarize_pivot'?100:50);
  const summaries=cells.map(group=>({values:visibleValues(group.values),count:group.rows.length,
    total:exactAnalysisTotal(dataTable(table,group.rows),index)}));
  return {coverage,measure:input.measure,units,group:input.group,
    ...(name==='summarize_pivot'?{split:input.split,cells:summaries}:{segments:summaries})};
}
module.exports={tools,run};
