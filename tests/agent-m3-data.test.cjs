const test=require('node:test');
const assert=require('node:assert/strict');
const {tools,run}=require('../electron/agent-m3-data.cjs');
const {approvedRows}=require('../electron/agent-data.bundle.cjs');

// The host first projects an approved selection, with all private rows omitted.
const visible='Category,Amount,Currency,Region,Invoice\nTravel,10.01,USD,West,A\nFood,20.02,USD,East,B\nTravel,0.03,USD,East,A\nFood,-0.01,USD,West,\n';
const complete=visible+'Private,999,USD,Private,Private\n';
const table=approvedRows(complete.slice(0,visible.length),'csv');
const call=(name,args={})=>{
  const result=run(name,{grantId:'synthetic',...args},table);
  assert.ok(!JSON.stringify(result).includes('Private'));
  return result;
};

test('M3 data publishes seven distinct grant-bound schemas',()=>{
  assert.equal(tools.length,7);
  assert.equal(new Set(tools.map(tool=>tool.name)).size,7);
  for(const tool of tools){
    assert.equal(tool.inputSchema.additionalProperties,false);
    assert.ok(tool.inputSchema.required.includes('grantId'));
  }
});

test('M3 distribution preserves exact decimal values and source-unit coverage',()=>{
  const result=call('summarize_distribution',{measure:'c2'});
  assert.equal(result.coverage,4);
  assert.equal(result.units,'USD');
  assert.equal(result.total,'30.05');
  assert.equal(result.mean,'7.51');
  assert.equal(result.median,'5.02');
  assert.equal(result.min,'-0.01');
  assert.equal(result.max,'20.02');
});

test('M3 quality, literal frequencies and duplicate keys report only approved cells',()=>{
  const quality=call('inspect_data_quality');
  assert.equal(quality.coverage,4);
  assert.equal(quality.columns.find(column=>column.id==='c5').blanks,1);
  const keys=call('find_duplicate_keys',{columns:['c5']});
  assert.equal(keys.blankRows,1);
  assert.equal(keys.duplicateGroups,1);
  assert.equal(keys.duplicateRows,2);
  assert.deepEqual(keys.groups,[{values:['A'],count:2,rowIds:['r1','r3']}]);
  const pivotKeys=call('find_duplicate_keys',{columns:['c5','c4']});
  assert.equal(pivotKeys.duplicateGroups,0);
  assert.throws(()=>call('find_duplicate_keys',{columns:['c5','c5']}),/distinct key/);
  const frequencies=call('column_frequencies',{column:'c5',limit:2});
  assert.equal(frequencies.distinct,3);
  assert.deepEqual(frequencies.frequencies,[{value:'A',count:2},{value:'B',count:1}]);
  assert.ok(call('column_frequencies',{column:'c5',limit:3}).frequencies.some(item=>item.value===''));
});

test('M3 ranking uses exact numeric order and stable row references',()=>{
  const ranked=call('rank_rows',{measure:'c2',direction:'descending',limit:3});
  assert.equal(ranked.units,'USD');
  assert.deepEqual(ranked.rows,[{rowId:'r2',value:'20.02'},{rowId:'r1',value:'10.01'},{rowId:'r3',value:'0.03'}]);
  const precise=approvedRows('Amount,Currency\n9007199254740990.1,USD\n9007199254740990.2,USD\n-1.02,USD\n-1.01,USD','csv');
  assert.deepEqual(run('rank_rows',{grantId:'synthetic',measure:'c1',direction:'ascending',limit:4},precise).rows.map(row=>row.rowId),['r3','r4','r1','r2']);
});

test('M3 segment and pivot totals are exact, literal and bounded',()=>{
  const segments=call('compare_segments',{measure:'c2',group:'c1'});
  assert.deepEqual(segments.segments,[{values:['Travel'],count:2,total:'10.04'},{values:['Food'],count:2,total:'20.01'}]);
  const pivot=call('summarize_pivot',{measure:'c2',group:'c1',split:'c4'});
  assert.equal(pivot.units,'USD');
  assert.deepEqual(pivot.cells,[{values:['Travel','West'],count:1,total:'10.01'},
    {values:['Food','East'],count:1,total:'20.02'},{values:['Travel','East'],count:1,total:'0.03'},
    {values:['Food','West'],count:1,total:'-0.01'}]);
  assert.throws(()=>call('summarize_pivot',{measure:'c2',group:'c1',split:'c1'}),/distinct measure/);
  const tooMany=approvedRows('Segment,Amount\n'+Array.from({length:51},(_,i)=>`G${i},1`).join('\n'),'csv');
  assert.throws(()=>run('compare_segments',{grantId:'synthetic',measure:'c2',group:'c1'},tooMany),/no more than 50/);
});

test('M3 numeric operations refuse mixed units and incomplete or unapproved measures',()=>{
  for(const text of ['Region,Amount,Currency\nEast,1,USD\nWest,2,EUR','Region,Amount,Currency\nEast,1,USD\nWest,,USD']){
    const invalid=approvedRows(text,'csv');
    for(const [name,args] of [['summarize_distribution',{}],['rank_rows',{direction:'ascending',limit:2}],
      ['compare_segments',{group:'c1'}],['summarize_pivot',{group:'c1',split:'c3'}]]){
      assert.throws(()=>run(name,{grantId:'synthetic',measure:'c2',...args},invalid),/complete approved numeric and unit scope/);
    }
  }
  assert.throws(()=>call('summarize_distribution',{measure:'private-column'}),/approved column/);
});
