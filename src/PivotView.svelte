<script lang="ts">
  import {onMount,tick,untrack} from 'svelte'
  import type {PeriodReportRequest} from "./data/pivot-report"
  import {native,type KeptState} from './shell-types'
  import type {DataTable} from './data/delimited'
  import type {TypeChoices} from './data/explore'
  import DataExport from './DataExport.svelte'
  import {drillSnapshot,type CapturedTableSnapshot,type DataInsertion,type DataPublication,type SnapshotInput} from './data/export'
  import {validateReplay} from './pilot/validate-replay'
  import {historyMessage} from './pilot/history-message'
  import {resolveRange,type RangePolicy} from './data/pivot-range'
  import {pivotSteps} from './data/pivot-steps'
  import {reviewedRange,calendarBuckets,pivotChart,comparePeriods,comparisonRows,initialPlan,operations,preparePivotQuery,validatePivotPair,pivotLimit,runPivot,cellAt,pivotAmount,displayAmount,compareGroups,comparePivot,snapshotPivot,snapshotRatePivot,pivotSchema,pivotRenames,remapPivot,type PivotPair,type PivotPlan,type PivotReport,type RateParts} from './data/pivot'
  let {table,overrides,revision,path,token,length,scope,onClose,exportInput,eol,onPublish,onInsertSnapshot,onPeriodReport,allowDrillExport,drillExportReview=$bindable()}:{
    table:DataTable;overrides:TypeChoices;revision:number;path?:string|null;token?:string;length:number;onClose:()=>void
    scope?:{repeat:Extract<RangePolicy,{kind:'filter'}>;count:number;selection:boolean;label:string;indexes:()=>number[]}
    exportInput:SnapshotInput;eol:string;allowDrillExport:boolean;drillExportReview?:HTMLDivElement
    onPublish?(args:DataPublication):Promise<boolean>;onInsertSnapshot?(args:DataInsertion):void;onPeriodReport?(args:PeriodReportRequest):void
  }=$props()
  let rangeChoice=$state<'filter'|'ids'>()
  let pickingRange=$state(false)
  let bound=$state.raw<{policy:RangePolicy,values:ReturnType<typeof reviewedRange>}>()
  function describe(policy:RangePolicy){
    if(policy.kind==='ids')return policy.ids.length+' exact IDs'
    const rule=policy.rule
    const op={eq:'=',lt:'<',gt:'>',blank:'is blank'}
    return [policy.term?'Contains “'+policy.term+'”':'',rule?rule.column+' ('+rule.type+') '+op[rule.op]+' '+rule.value:''].filter(Boolean).join(' · ')
  }
  const names=untrack(()=>table.header.map(h=>h.value))
  let plan=$state(initialPlan(names))
  let query=$state('')
  let preparedPair=$state<PivotPair>()
  let queryRequiresPrepare=$state(false)
  let error=$state('')
  let notice=$state('')
  let report=$state.raw<PivotReport>()
  let rows=$state.raw<number[]>([])
  let page=$state(0)
  let rowLabel=$state('')
  let rowRate=$state('')
  let evidence=$state<HTMLElement>()
  let recordsExport=$state.raw<{snapshot:CapturedTableSnapshot,input:SnapshotInput,report:PivotReport,rows:number[]}>()
  let recordsExportError=$state('')
  let exportRecordsButton=$state<HTMLButtonElement>()
  const currentRecordsExport=$derived(allowDrillExport && recordsExport && recordsExport.input===exportInput &&
    recordsExport.report===report && recordsExport.rows===rows ? recordsExport : undefined)
  $effect(()=>{
    if(recordsExport && !currentRecordsExport)closeRecordsExport()
  })
  const bucket=$derived((report?.plan??plan).bucket??'month')
  let earlierPeriod=$state('')
  let laterPeriod=$state('')
  let comparable=$state(false)
  const earlier=$derived(report?.periods.length===2?report.periods[0]:earlierPeriod)
  const later=$derived(report?.periods.length===2?report.periods[1]:laterPeriod)
  const canCompare=$derived(!!report&&['sum','count'].includes(report.plan.op)&&report.periods.length>=2)
  const pairReady=$derived(canCompare&&!!earlier&&!!later&&earlier<later)
  const comparison=$derived.by(()=>{
    if(!report||!pairReady||(!comparable&&!report.change))return
    try{return {result:comparePeriods(report,earlier,later)}}
    catch(e){return {error:(e as Error).message}}
  })
  let changesOnly=$state(false)
  let serial=0
  let running=$state(false)
  let busy=$state(false)
  let stored=$state.raw<KeptState>({state:'checking'})
  let name=$state('')
  let confirmation=$state<'keep'|'replace'|'forget'|null>(null)
  let replay=$state(false)
  let explicitResume=$state(false)
  let computedAt=''
  let replacements=$state<string[]>([])
  let reviewed=$state.raw<[string,string][]>([])
  const schema=$derived(pivotSchema(table,overrides))
  const mapping=$derived.by(()=>{
    if(!replay || stored.rangePolicy || !stored.pivot || stored.pivot.rate || report || stored.pivot.schema===schema)return
    try{return {fields:pivotRenames(stored.pivot,schema)}}
    catch(e){return {reason:(e as Error).message}}
  })
  const roles=['id','group','period','measure','adjust','currency'] as const
  const roleNames={id:'Record ID',group:'Group',period:'Date',measure:'Measure',adjust:'Adjustment',currency:'Currency'}
  let delta=$state.raw<ReturnType<typeof comparePivot>>()
  const canReport=$derived(!!onPeriodReport && explicitResume && !!report && !!delta && !scope && !bound && !stored.rangePolicy && !!path && !!token && !!stored.id && stored.generation!==undefined && stored.pivot?.recipe.op==="sum" && report.plan.op==="sum" && report.schema===stored.pivot.schema && report.unit===stored.pivot.unit && /^[A-Z]{3}$/.test(report.unit) && report.count===table.rows.length && !confirmation && !busy && !running)
  function periodReport(period:string){
    if(!canReport || !report || !stored.id || stored.generation===undefined || !path || !token)return
    const cell=cellAt(report,"",period)
    if(!cell || !Number.isSafeInteger(cell.value) || !cell.rows.length)return
    const current=report, baseline=stored, n=serial
    onPeriodReport?.({revision,path,token,id:stored.id,generation:stored.generation,
      previous:stored.receipts?.find(receipt=>receipt.period===period),
      values:{period,amount:cell.value,count:cell.rows.length,totalCount:current.count,unit:current.unit,when:computedAt},
      valid:()=>serial===n && report===current && stored===baseline && canReport})
  }
  let includeGroups=$state(false)
  let groupChanges=$state.raw<ReturnType<typeof compareGroups>>()
  let chartGroup=$state('')
  let chartPeriod=$state('')
  let chartBy=$state<'period'|'group'>('period')
  let returnTo:HTMLButtonElement|undefined
  let reviewBox=$state<HTMLElement>()
  let changeBox=$state<HTMLElement>()
  const invalidGroup=$derived(report?.groups.some(g=>g.length>160 || g!==g.trim().normalize('NFC')))
  const preview=$derived.by(()=>{
    if(!confirmation || confirmation==='forget' || !report)return
    if(report.plan.op==='rate'){
      const group=includeGroups?chartGroup:undefined
      return bound?bound.values.snapshotRate('',group):snapshotRatePivot(report,'',group)
    }
    if(includeGroups)return bound?bound.values.snapshot('',chartGroup):snapshotPivot(report,'',chartGroup)
  })
  async function showReview(){
    await tick()
    reviewBox?.scrollIntoView({block:'nearest'})
  }
  let resultOffset=$state(0)
  let previewOffset=$state(0)
  const groupLimit=$derived(Math.floor(800/((report?.periods.length??0)+1)))
  let groupPage=$state(0)
  const changedGroupsByPeriod=$derived(new Set(groupChanges?.map(row=>row.period)))
  const changedPeriods=$derived(delta?.filter(d=>d.changed || d.delta!==0 || changedGroupsByPeriod.has(d.period))??[])
  const numeric=$derived(!['count','distinct'].includes(plan.op))
  const rate=$derived(plan.op==='rate')
  let approvedScope=$state(false)
  const rangeLabel=$derived(scope?.label ?? (bound?describe(bound.policy):''))
  const coverage=$derived(rangeLabel?(scope?.count??report?.count)+' of '+table.rows.length+' rows'
    :stored.rangePolicy?'Review saved range':'All '+table.rows.length.toLocaleString()+' rows')
  const limit=$derived(pivotLimit(table.rows.length,names.length,length))
  const chart=$derived(report?pivotChart(report,chartBy,chartBy==='period'?chartGroup:chartPeriod):undefined)
  function closeRecordsExport(restoreFocus=false){
    recordsExport=undefined;recordsExportError=''
    if(restoreFocus)exportRecordsButton?.focus()
  }
  async function openRecordsExport(){
    if(!report||!rows.length||!allowDrillExport)return
    recordsExportError=''
    if(!currentRecordsExport){
      try{
        recordsExport={snapshot:drillSnapshot(table,report,rows,overrides,revision,eol),input:exportInput,report,rows}
      }catch(e){
        recordsExportError=(e as Error).message
        return
      }
    }
    await tick()
    drillExportReview?.focus({preventScroll:true})
    drillExportReview?.scrollIntoView({block:'nearest'})
  }
  function closeRows(){
    closeRecordsExport()
    rows=[]
    const trigger=returnTo
    returnTo=undefined
    if(trigger?.isConnected)trigger.focus()
  }
  function clearEvidence(){
    closeRecordsExport()
    rows=[];returnTo=undefined
  }
  function changePeriod(which:'earlier'|'later',period:string){
    if(which==='earlier')earlierPeriod=period
    else laterPeriod=period
    comparable=false
    clearEvidence()
  }
  function calculation(op:PivotPlan['op']){
    if(plan.op==='rate'||op==='rate'){
      plan.adjust='';plan.operator='+';condition(undefined)
      delete plan.denominator
      if(op==='rate'){plan.version=3;plan.denominator=''}
    }
    plan.op=op
    if(op==='count'||op==='distinct'){plan.adjust='';condition(undefined)}
  }
  function condition(when:PivotPlan['when']){
    plan.when=when
    plan.version=when?2:1
    plan.complete=false
  }
  function reset(){
    closeRecordsExport()
    rangeChoice=undefined;pickingRange=false;bound=undefined
    chartBy='period';chartPeriod='';returnTo=undefined
    replacements=[];reviewed=[];resultOffset=0;previewOffset=0
    groupChanges=undefined;groupPage=0;includeGroups=false
    earlierPeriod='';laterPeriod='';comparable=false
    preparedPair=undefined;queryRequiresPrepare=false
    report=undefined;rows=[];changesOnly=false;page=0;chartGroup='';error='';notice='';confirmation=null;delta=undefined;replay=false
  }
  function editPlan(){
    const needsPrepare=!!preparedPair||queryRequiresPrepare
    reset()
    queryRequiresPrepare=needsPrepare&&!!query.trim()
    if(needsPrepare)plan.complete=false
  }
  function editQuery(value:string){
    query=value
    if(preparedPair||queryRequiresPrepare)editPlan()
    queryRequiresPrepare=!!query.trim()
  }
  function cancel(){
    serial++;running=false;busy=false;editPlan();notice='Analysis cancelled.'
  }
  function clear(){
    approvedScope=false;explicitResume=false;cancel();stored={state:'unavailable'};name='';query='';queryRequiresPrepare=false;notice='';plan=initialPlan(names)
  }
  async function prepareRange(){
    if(!scope||!rangeChoice||!report||!native.keptWork||!token||!path||busy||(scope.selection&&rangeChoice!=='ids'))return
    const n=++serial
    busy=true;error=''
    try{
      const check=await native.keptWork('check',{path,token})
      if(n!==serial)return
      if(check.id){
        stored=check;pickingRange=false
        return
      }
      if(check.state!=='none')throw Error('Cannot verify the saved checks. Reopen the file before saving.')
      const choice=rangeChoice==='filter'&&!scope.selection?scope.repeat:{kind:'selection' as const,indexes:scope.indexes()}
      const resolved=await resolveRange(table,report.plan.id,overrides,choice,()=>n===serial)
      if(n!==serial)return
      bound={policy:resolved.policy,values:reviewedRange(report,resolved.indexes)}
      stored=check
      name='';includeGroups=false;previewOffset=0;pickingRange=false;confirmation='keep'
      await showReview()
    }catch(e){if(n===serial)error=(e as Error).message}
    finally{if(n===serial)busy=false}
  }
  function savedMethod(r:PivotReport){
    const group=includeGroups?chartGroup:undefined
    if(r.plan.op==='rate'){
      const baseline=bound?bound.values.snapshotRate(name,group):snapshotRatePivot(r,name,group)
      return {version:5,name:baseline.name,baseline,policy:bound?.policy??null,sourceCount:table.rows.length}
    }
    if(!bound)return snapshotPivot(r,name,group)
    const baseline=bound.values.snapshot(name,group)
    return {version:4,name:baseline.name,baseline,policy:bound.policy,sourceCount:table.rows.length}
  }
  async function history(action:'check'|'resume'|'forget'|'keep'|'replace'){
    if((scope && (action!=='keep'||!bound))||!native.keptWork||busy||!token||!path||limit)return
    const n=++serial
    busy=true
    try{
      const next=await native.keptWork(action,{path,token,id:stored.id,generation:stored.generation,
        method:report&&(action==='keep'||action==='replace')?savedMethod(report):undefined})
      if(n!==serial)return
      if(action==='resume'||preparedPair||queryRequiresPrepare)query=''
      reset();stored=next;explicitResume=action==="resume" && !!next.pivot
      if(action==='resume'&&next.pivot){
        plan={...next.pivot.recipe,complete:false}
        name=next.pivot.name
        replay=true
      }else if(action==='keep'||action==='replace')notice='Pivot saved privately.'
      else if(action==='forget'){name='';notice='Saved pivot forgotten.'}
    }catch(e){
      if(n===serial){
        confirmation=null
        error=historyMessage(e)
        if(action==='resume'||action==='check')stored={state:'unavailable'}
      }
    }
    finally{if(n===serial)busy=false}
  }
  onMount(()=>{
    if(!scope&&token&&path&&!limit)void history('check')
    const lock=native?.onSuspend?.(clear),change=native?.onHistoryChanged?.(clear)
    return ()=>{serial++;lock?.();change?.()}
  })
  function propose(){
    reset()
    try{
      const prepared=preparePivotQuery(query,names,$state.snapshot(plan))
      plan=prepared.plan;preparedPair=prepared.pair
      if(preparedPair)plan.complete=false
      notice='Review the fields and units before running.'
    }catch(e){queryRequiresPrepare=true;error=(e as Error).message}
  }
  async function run(){
    if(limit||running||busy||queryRequiresPrepare||(scope&&!approvedScope))return
    const n=++serial
    const repeat=replay
    const requestedPair=repeat?undefined:$state.snapshot(preparedPair)
    const pairs=mapping?.fields?.missing.map(({name},i):[string,string]=>[name,replacements[i]])
    if(mapping && !pairs)return
    reset()
    replay=repeat
    preparedPair=requestedPair
    if(requestedPair)plan.complete=false
    running=true
    try{
      let prior=repeat?stored.pivot:undefined
      if(prior?.rate){
        if(prior.schema!==schema)throw Error('Columns or types changed. Restore the saved schema before rechecking this rate.')
        plan={...prior.recipe,complete:false}
      }
      if(prior && pairs){
        const valid=await validateReplay(stored,path,token)
        if(n!==serial)return
        if(!valid){clear();error=historyMessage('[stale]');return}
        prior=remapPivot(prior,schema,Object.fromEntries(pairs))
        plan={...prior.recipe,complete:false}
        reviewed=pairs
      }
      let resolved
      if(prior && stored.rangePolicy){
        if(prior.schema!==schema)throw Error('Columns or types changed. Restore the saved schema before rechecking this range.')
        if(!await validateReplay(stored,path,token)){
          if(n===serial){clear();error=historyMessage('[stale]')}
          return
        }
        if(n!==serial)return
        resolved=await resolveRange(table,prior.recipe.id,overrides,stored.rangePolicy,()=>n===serial)
        if(n!==serial)return
      }
      const next=await runPivot(table,$state.snapshot(plan),overrides,length,()=>serial===n,resolved?.indexes??scope?.indexes())
      if(n!==serial)return
      if(requestedPair){
        validatePivotPair(requestedPair,next.periods)
        earlierPeriod=requestedPair.earlier;laterPeriod=requestedPair.later
      }
      if(prior){
        // The file may have changed since Resume or during a long calculation.
        const valid=await validateReplay(stored,path,token)
        if(n!==serial)return
        if(!valid){
          clear()
          error=historyMessage('[stale]')
          return
        }
        if(resolved){
          const values=reviewedRange(next,resolved.indexes)
          const changes=values.compare(prior)
          bound={policy:resolved.policy,values}
          groupChanges=changes.groups
          delta=changes.periods
        }else{
          delta=comparePivot(prior,next)
          groupChanges=compareGroups(prior,next)
        }
        if(prior.version===3 && prior.chartGroup){
          if(next.groups.includes(prior.chartGroup))chartGroup=prior.chartGroup
          else notice='The saved chart group is missing. Showing all groups.'
        }
      }
      computedAt=new Date().toISOString()
      report=next
      if(prior){
        await tick()
        if(n===serial)changeBox?.scrollIntoView({block:'start'})
      }
    }catch(e){if(n===serial)error=(e as Error).message}
    finally{if(n===serial)running=false}
  }
  function rateComponents(r:PivotReport,cell:ReturnType<typeof cellAt>){
    if(r.rateCurrency&&cell?.numerator!==undefined&&cell.denominator!==undefined)
      return 'Numerator '+displayAmount(r.rateCurrency,cell.numerator)+' / Denominator '+displayAmount(r.rateCurrency,cell.denominator)
    return ''
  }
  function rateDetail(r:PivotReport,cell:ReturnType<typeof cellAt>){
    return r.rateCurrency&&cell?displayAmount(r.unit,cell.value)+' · '+rateComponents(r,cell):''
  }
  function rowCount(count:number){return count+(count===1?' row':' rows')}
  function rateParts(currency:string,parts?:RateParts){
    return parts?'Numerator '+displayAmount(currency,parts.numerator)+' · Denominator '+displayAmount(currency,parts.denominator)+' · '+rowCount(parts.count):'No records'
  }
  function rateChangeLabel(before:RateParts,after:RateParts){
    const amounts=before.numerator!==after.numerator || before.denominator!==after.denominator
    const count=before.count!==after.count
    return amounts?(count?'Changed amounts and row count':'Changed amounts'):count?'Changed row count':''
  }
  function percentagePoints(delta:number){return (delta/100).toFixed(2)+' percentage points'}
  async function inspectRows(indexes:number[],label:string,trigger?:HTMLButtonElement,rateEvidence=''){
    closeRecordsExport()
    returnTo=trigger
    rows=indexes
    rowLabel=label
    rowRate=rateEvidence
    page=0
    await tick()
    evidence?.focus({preventScroll:true})
    evidence?.scrollIntoView({block:'nearest'})
  }
  function drill(group:string,period:string,caption=period){
    if(report){
      const cell=cellAt(report,group,period)
      void inspectRows(cell?.rows??[],[group,caption].filter(Boolean).join(' · ')||'All records',undefined,rateDetail(report,cell))
    }
  }
  function drillComparison(group:string,trigger:HTMLButtonElement){
    if(report&&comparison?.result)void inspectRows(comparisonRows(report,group,earlier,later),group+' · '+earlier+' and '+later,trigger)
  }
</script>

<section class="pivot" aria-label="Pivot analysis">
  <header><strong>Pivot analysis</strong><small>Local · {coverage} · Revision {revision}</small><button onclick={onClose}>Close pivot</button></header>
  {#if rangeLabel}
    <p>{rangeLabel} · {table.rows.length-(scope?.count??report?.count??0)} excluded.{scope?' This snapshot is temporary.':''}</p>
  {/if}
  {#if limit}<p role="status">{limit}</p>
  {:else if scope && !approvedScope}
    {#if scope.count}
      <button class="run" onclick={()=>approvedScope=true}>Use {scope.count} {scope.count===1?'row':'rows'}</button>
    {:else}
      <p role="status">{scope.selection?'No selected rows match':'No rows match'} the current filters.</p>
    {/if}
    <small>Clear filters and row selections to analyze the full table.</small>
  {:else}
    {#if stored.id && !scope}
      {#if stored.state==='detached'}<p>Source replaced. Reopen the original file.</p>
      {:else if stored.method}<p>Use Check totals to run this file’s saved calculation.</p>
      {:else if stored.pivot}
        <p><strong>{stored.pivot.name}</strong> · Saved {new Date(stored.when!).toLocaleString()} · {stored.pivot.count} rows · {displayAmount(stored.pivot.unit,stored.pivot.grand)}</p>
        {#if stored.pivot.rate}
          <p>Saved weighted rate · {stored.pivot.recipe.measure} / {stored.pivot.recipe.denominator} · {stored.pivot.rate.currency} · Input scale {stored.pivot.recipe.scale}. {rateParts(stored.pivot.rate.currency,stored.pivot.rate.grand)}</p>
        {/if}
        {#if stored.rangePolicy}
          <p>Saved range · {describe(stored.rangePolicy)} · {stored.pivot.count} of {stored.rangeSourceCount} rows</p>
          {#if stored.rangePolicy.kind==='ids'}
            <details><summary>Review saved IDs</summary><ul class="scroll">{#each stored.rangePolicy.ids as id}<li>{id}</li>{/each}</ul></details>
          {/if}
        {/if}
        {#if !report && replay}
          <strong>Saved analysis steps</strong>
          <ol class="saved-steps" aria-label="Saved analysis steps">
            {#each pivotSteps(stored.pivot,stored.rangePolicy,stored.rangeSourceCount) as step}
              <li>{step}</li>
            {/each}
          </ol>
        {/if}
        <button disabled={busy||running} onclick={()=>{query='';reset();plan={...stored.pivot!.recipe,complete:false};replay=true}}>Restore saved fields</button>
      {:else}
        <button disabled={busy||running} onclick={()=>history('resume')}>Resume saved analysis</button>
      {/if}
      {#if stored.pivot||stored.state==='detached'}<button disabled={busy||running} onclick={()=>confirmation='forget'}>Forget saved pivot…</button>{/if}
    {:else if !scope && stored.state==='unavailable'}
      <button disabled={busy||running} onclick={()=>history('check')}>Retry history</button>
    {/if}
    {#if report}
      <header><span>{report.plan.op} {plan.op==='count'?'rows':plan.measure} {rate?' / '+plan.denominator:''} {numeric&&plan.adjust?plan.operator+' '+plan.adjust+(plan.when?' (only if the raw adjustment is '+plan.when+')':''):''} · {plan.group} by {bucket} · {numeric?plan.scale:'records'}</span>
        {#if !stored.rangePolicy && !stored.pivot?.rate}<button disabled={busy} onclick={editPlan}>Edit plan</button>{/if}</header>
    {:else if stored.pivot && (stored.rangePolicy || stored.pivot.rate)}
      <p>{plan.op} {plan.measure} {rate?' / '+plan.denominator:''} {plan.adjust?plan.operator+' '+plan.adjust:''} {plan.when?'when adjustment is '+plan.when:''} · {plan.group} by {bucket} of {plan.period} · {numeric?plan.scale:'records'} · ID {plan.id}</p>
      <button class="run" disabled={busy||running||!!confirmation} onclick={()=>{replay=true;void run()}}>Recheck saved pivot</button>
    {:else if mapping && stored.pivot}
      <fieldset disabled={busy||running||!!confirmation}>
        <legend>Review changed columns</legend>
        {#if mapping.fields}
          {@const recipe=stored.pivot.recipe}
          <p>Choose the new name for each column. Check that the meaning and units are unchanged. Hearth rechecks values used in the calculation.</p>
          <p>{recipe.op} {recipe.measure} {recipe.adjust?recipe.operator+' '+recipe.adjust:''} {recipe.when?'when adjustment is '+recipe.when:''} · {recipe.group} by {recipe.period} · {recipe.currency} {recipe.currency?recipe.scale:''}</p>
          <div class="fields">
            {#each mapping.fields.missing as field,i}
              {@const role=roles.find(key=>recipe[key]===field.name)}
              <label>{field.name}{role && roleNames[role]===field.name?'':' · '+(role?roleNames[role]:'Other column')} ({field.type})
                <select aria-label={'Replace '+field.name+' with'} value={replacements[i]??''} onchange={e=>replacements[i]=e.currentTarget.value}>
                  <option value="">Choose column</option>
                  {#each mapping.fields.added as column}
                    <option value={column} disabled={replacements.includes(column)&&replacements[i]!==column}>{column}</option>
                  {/each}
                </select>
              </label>
            {/each}
          </div>
          <p>Rechecking leaves your saved pivot unchanged until you confirm an update.</p>
          <button class="run" disabled={mapping.fields.missing.some((_,i)=>!replacements[i])} onclick={run}>Confirm mapping and recheck</button>
        {:else}
          <p role="alert">{mapping.reason} The saved pivot is unchanged.</p>
        {/if}
        <button onclick={()=>{reset();plan=initialPlan(names)}}>Cancel mapping</button>
      </fieldset>
    {:else}
    <fieldset disabled={busy||running}>
      <div class="ask">
        <input aria-label="Analysis request" maxlength="320" placeholder="Sum Gross + Adjustment by Category and Month in cents" value={query} oninput={event=>editQuery(event.currentTarget.value)}/>
        <button disabled={!query.trim()} onclick={propose}>Prepare plan</button>
      </div>
      <details><summary>Supported questions</summary>
        <p>Try “Which categories contributed most to the change in net spend from 2026-01 to 2026-03, using Date in cents?”, “How did net spend change by category from 2026-01 to 2026-02 in cents?” or “Show monthly net spend by category in cents”. Net spend adds Gross and Adjustment. For one measure, try “Show monthly sum of Amount by Category in units” or “Show monthly average of Amount by Category, using Date in units”. Review the column choices and input scale before running.</p>
        <p>Use exact column names. Try “sum Amount by Region and Date in units” or “count rows by Category and Month in units”. Measures support sum, mean, min, max and distinct. Try “rate Returned / Gross by Category and Month in cents” for a weighted rate. Add or subtract one other money column for other money calculations. Group by month or add “per quarter” or “per year” at the end. For two amounts, append “when adjustment is negative” or “when adjustment is positive”. For sum or count, append “compare 2026-01 to 2026-03” to request two comparable periods.</p>
      </details>
      <div class="fields" onchange={editPlan}>
        <label>Calculation<select value={plan.op} onchange={e=>calculation(e.currentTarget.value as PivotPlan['op'])}>{#each operations as op}<option value={op}>{op}</option>{/each}</select></label>
        {#each [{key:'id',label:'Record ID'},{key:'group',label:'Group rows'},{key:'period',label:'Month or date'},{key:'measure',label:rate?'Numerator':'Measure'},{key:'adjust',label:'Adjust with'},{key:'currency',label:'Currency column'}] as spec}
          {#if !(spec.key==='measure'&&plan.op==='count') && (!(spec.key==='adjust'||spec.key==='currency') || numeric) && !(spec.key==='adjust'&&rate)}
            <label>{spec.label}
              <select aria-label={spec.label} value={plan[spec.key as 'id']} onchange={e=>{plan[spec.key as 'id']=e.currentTarget.value;if(spec.key==='adjust')condition(undefined);if(spec.key==='period')plan.complete=false}}>
                <option value="">{spec.key==='adjust'?'None':'Choose column'}</option>
                {#each names as column}<option value={column}>{column}</option>{/each}
              </select>
            </label>
          {/if}
        {/each}
        {#if rate}
          <label>Denominator<select value={plan.denominator??''} onchange={e=>plan.denominator=e.currentTarget.value}>
            <option value="">Choose column</option>
            {#each names as column}<option value={column}>{column}</option>{/each}
          </select></label>
        {/if}
        <label>Group dates by
          <select value={bucket} onchange={e=>{plan.bucket=e.currentTarget.value as typeof bucket;plan.complete=false}}>
            {#each calendarBuckets as period}<option value={period}>{period}</option>{/each}
          </select>
        </label>
        {#if numeric}
          {#if !rate && plan.adjust}<label>Operator<select bind:value={plan.operator}><option value="+">Add</option><option value="-">Subtract</option></select></label>
          <label>Apply adjustment
            <select value={plan.when??''} onchange={e=>condition((e.currentTarget.value||undefined) as PivotPlan['when'])}>
              <option value="">Always</option>
              <option value="negative">Only when adjustment is negative</option>
              <option value="positive">Only when adjustment is positive</option>
            </select>
          </label>{/if}
          <label>Input scale<select bind:value={plan.scale}><option value="units">Decimal units</option><option value="cents">Integer cents</option></select></label>
        {/if}
      </div>
      <p>Review · {plan.op} {plan.op==='count'?'rows':plan.measure || '…'} {rate?' / '+(plan.denominator||'…'):''} {numeric&&plan.adjust?plan.operator+' '+plan.adjust+(plan.when?' (only if the raw adjustment is '+plan.when+')':''):''} by {plan.group||'…'} and calendar {bucket} of {plan.period||'…'}{numeric?' · '+plan.scale:''}.</p>
      {#if preparedPair}
        <p>Compare {preparedPair.earlier} to {preparedPair.later} · Availability checked when you run.</p>
      {:else if queryRequiresPrepare}
        <p>Prepare the edited request or clear it to use the manual plan.</p>
      {/if}
      {#if rate}
        <p>Weighted rate · sum of numerator ÷ sum of denominator × 100. Both amount fields must use {plan.currency||'the currency column'} and the selected input scale. Every denominator must be positive. Signed numerators can produce negative rates or rates above 100%.</p>
        <small>Save reviewed rates to recheck the same periods across source revisions.</small>
      {:else if !preparedPair && !queryRequiresPrepare}
        <label class="pair"><input type="checkbox" bind:checked={plan.complete} onchange={()=>{report=undefined;rows=[];delta=undefined;confirmation=null}}/> Both {bucket}s are complete and comparable (if exactly two are observed)</label>
      {/if}
      <button class="run" disabled={queryRequiresPrepare} onclick={run}>{replay?'Recheck saved pivot':'Run pivot'}</button>
    </fieldset>
    {/if}
    {#if running}<button onclick={cancel}>Cancel analysis</button>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
    {#if notice && !delta}<p role="status">{notice}</p>{/if}
    {#if report}
      {@const r=report}
      {#if r.adjustments}
        <p>Adjustment applied to {r.adjustments.count} of {r.count} records · {r.count-r.adjustments.count} skipped adjustments · {rangeLabel?'All scoped records':'All records'} included.</p>
      {/if}
      <p><strong>{r.plan.op} · {displayAmount(r.unit,r.grand)}</strong> · {r.count} records · Click a value to inspect its source rows. A dash means no records.</p>
      {#if canReport}
        <div class="checks">{#each r.periods as period}<button onclick={()=>periodReport(period)}>Report {period}</button>{/each}</div>
      {/if}
      {#if r.rateCurrency}
        <p>Weighted rate · {r.plan.measure} / {r.plan.denominator} · {r.rateCurrency} · Input scale: {r.plan.scale}. Each rate uses the summed numerator and denominator for the contributing records. Signed numerators can produce negative rates or rates above 100%.</p>
      {/if}
      {#if r.groups.length>groupLimit}
        <div class="checks">
          <button disabled={!resultOffset} onclick={()=>resultOffset-=groupLimit}>Previous groups</button>
          <span aria-live="polite">Groups {resultOffset+1}–{Math.min(resultOffset+groupLimit,r.groups.length)} of {r.groups.length} · Totals include all groups</span>
          <button disabled={resultOffset+groupLimit>=r.groups.length} onclick={()=>resultOffset+=groupLimit}>Next groups</button>
        </div>
      {/if}
      <div class="report-grid"><div class="scroll">
        <table aria-label="Pivot results">
          <thead><tr><th>{r.plan.group}</th>{#each r.periods as period}<th>{period}</th>{/each}<th>Overall</th></tr></thead>
          <tbody>
            {#each r.groups.slice(resultOffset,resultOffset+groupLimit) as group,i}
              <tr><th>{group}</th>
                {#each r.periods as period}
                  {@const cell=cellAt(r,group,period)}
                  <td>{#if cell}<button aria-label={group+' '+period+' '+displayAmount(r.unit,cell.value)} onclick={()=>drill(group,period)}>{displayAmount(r.unit,cell.value)}</button>{#if r.rateCurrency}<small class="rate-components">{rateComponents(r,cell)}</small>{/if}{:else}—{/if}</td>
                {/each}
                <td><button onclick={()=>drill(group,'')}>{displayAmount(r.unit,r.subtotals[resultOffset+i])}</button>{#if r.rateCurrency}<small class="rate-components">{rateComponents(r,cellAt(r,group,''))}</small>{/if}</td>
              </tr>
            {/each}
            <tr><th>All groups</th>{#each r.periods as period,i}<td><button onclick={()=>drill('',period)}>{displayAmount(r.unit,r.totals[i])}</button>{#if r.rateCurrency}<small class="rate-components">{rateComponents(r,cellAt(r,'',period))}</small>{/if}</td>{/each}<td><button onclick={()=>drill('','')}>{displayAmount(r.unit,r.grand)}</button>{#if r.rateCurrency}<small class="rate-components">{rateComponents(r,cellAt(r))}</small>{/if}</td></tr>
          </tbody>
        </table>
      </div>
      {#if chart}
      {@const slice=chartBy==='period'?chartGroup:chartPeriod}
      <figure aria-label={'Actual results by '+(chartBy==='period'?bucket:r.plan.group)}>
        <figcaption>Actual {r.plan.op} · {r.unit} · {slice?slice+' · ': 'All '}{chart.count} {chart.count===1?'record':'records'}{#if rangeLabel} · {coverage} · {rangeLabel}{/if}</figcaption>
        <div class="checks">
          <label>Chart by<select disabled={busy||!!confirmation} bind:value={chartBy} onchange={clearEvidence}>
            <option value="period">Periods</option>
            <option value="group">Groups</option>
          </select></label>
          {#if chartBy==='period'}
            <label>Chart group<select disabled={busy||!!confirmation} bind:value={chartGroup} onchange={clearEvidence}>
              <option value="">All groups</option>
              {#each r.groups as group}<option value={group}>{group}</option>{/each}
            </select></label>
          {:else}
            <label>Chart period<select disabled={busy||!!confirmation} bind:value={chartPeriod} onchange={clearEvidence}>
              <option value="">All periods</option>
              {#each r.periods as period}<option value={period}>{period}</option>{/each}
            </select></label>
            <small>Group comparison applies to this session.</small>
          {/if}
        </div>
        {#each chart.rows as point}
          <div class="bar" data-label={point.label}>
            <span>{point.label}</span>
            <div class="track" aria-hidden="true">
              {#if point.value!==undefined}<i class:negative={point.value<0} style:left={point.left+'%'} style:width={point.width+'%'}></i>{/if}
              <span class="axis" style:left={chart.zero+'%'}></span>
            </div>
            {#if point.value===undefined}
              <strong>No records</strong>
            {:else}
              {@const amount=displayAmount(r.unit,point.value)}
              {@const label=[point.group,point.period].filter(Boolean).join(' · ')}
              {@const cell=cellAt(r,point.group,point.period)!}
              <button aria-label={'Show chart records for '+label+' · '+amount+' · '+point.count+(r.rateCurrency?' · '+rateComponents(r,cell):'')}
                onclick={event=>inspectRows(cell.rows,label,event.currentTarget,rateDetail(r,cell))}><strong>{amount}</strong>{#if r.rateCurrency}<small class="rate-components">{rateComponents(r,cell)}</small>{/if}</button>
            {/if}
          </div>
        {/each}
      </figure>
      {/if}
      </div>
      {#if r.plan.op!=='rate'}
      <section class="findings" aria-label="Pivot findings">
        {#if canCompare && r.periods.length>2}
          <div class="checks">
            <label>Earlier period<select value={earlierPeriod} disabled={busy||!!confirmation} onchange={event=>changePeriod('earlier',event.currentTarget.value)}>
              <option value="">Choose earlier period</option>
              {#each r.periods as period}<option value={period} disabled={period===r.periods[r.periods.length-1]||!!laterPeriod&&period>=laterPeriod}>{period}</option>{/each}
            </select></label>
            <label>Later period<select value={laterPeriod} disabled={busy||!!confirmation} onchange={event=>changePeriod('later',event.currentTarget.value)}>
              <option value="">Choose later period</option>
              {#each r.periods as period}<option value={period} disabled={period===r.periods[0]||!!earlierPeriod&&period<=earlierPeriod}>{period}</option>{/each}
            </select></label>
          </div>
        {/if}
        {#if canCompare && !r.change}
          <label class="pair"><input type="checkbox" disabled={!pairReady||busy||!!confirmation} checked={comparable} onchange={event=>{comparable=pairReady&&event.currentTarget.checked;clearEvidence()}}/> These periods are complete and comparable</label>
          {#if r.periods.length===2}<small>{earlier} → {later}</small>{/if}
        {/if}
        {#if comparison?.result}
          {@const {change,findings,groupCount,before,after,beforeCount,afterCount}=comparison.result}
          <strong>Change · {displayAmount(r.unit,change.delta)} · {change.percent}</strong>
          <small>{earlier} → {later} · {change.contributions.length} of {groupCount} groups present in both {bucket}s</small>
          <small>{earlier} · {displayAmount(r.unit,before)} · {beforeCount} {beforeCount===1?'record':'records'} → {later} · {displayAmount(r.unit,after)} · {afterCount} {afterCount===1?'record':'records'}</small>
          {#if findings.leaders.length>1}<p>Largest changes are tied in magnitude.</p>
          {:else if !findings.changed && change.contributions.length}<p>No change in the comparable groups.</p>{/if}
          {#if findings.changed}
            <div class="movements">
              {#each change.contributions.filter(c=>c.delta!==0) as item}
                <button onclick={event=>drillComparison(item.group,event.currentTarget)} aria-label={'Inspect change for '+item.group}>
                  {#if findings.leaders.includes(item.group)}<b>{findings.missing.length?'Largest comparable':'Largest'} · </b>{/if}
                  {item.group} · {item.delta>0?'+':''}{displayAmount(r.unit,item.delta)}
                </button>
              {/each}
            </div>
          {/if}
          {#if findings.missing.length}
            <details>
              <summary>Missing {bucket}s in {findings.missing.length} {findings.missing.length===1?'group':'groups'}</summary>
              <p>Group changes exclude these gaps. Comparison totals include all observed records in the two periods.</p>
              {#each findings.missing as gap}
                <button onclick={event=>drillComparison(gap.group,event.currentTarget)}>{gap.group} · No records in {gap.period}</button>
              {/each}
            </details>
          {/if}
        {:else if comparison?.error}
          <p role="alert">{comparison.error}</p>
        {:else if !['sum','count'].includes(r.plan.op)}
          <small>Compare {bucket}s with sum or count.</small>
        {:else if r.periods.length<2}
          <small>Comparison requires at least two observed {bucket}s.</small>
        {/if}
        {#if r.signs}
          <div class="checks">
            <span>Inspect row values{r.periods.length>2?' · All report periods':''}</span>
            {#each ['negative','zero','positive'] as sign}
              {@const indexes=r.signs[sign as keyof typeof r.signs]}
              <button disabled={!indexes.length} onclick={()=>inspectRows(indexes,sign+' row values'+(r.periods.length>2?' · All report periods':''))}>
                {indexes.length} {sign}
              </button>
            {/each}
          </div>
        {/if}
      </section>
      {/if}
      {#if delta}
        <section bind:this={changeBox} aria-label="Changes from the saved pivot">
          <header>
            <strong>Changes from the saved pivot</strong>
            <label class="pair"><input type="checkbox" bind:checked={changesOnly}/>Only changed {bucket}s ({changedPeriods.length})</label>
          </header>
          {#if notice}<p role="status">{notice}</p>{/if}
          {#each reviewed as [from,to]}<p>Reviewed column · {from} → {to}</p>{/each}
          {#if stored.pivot}
            <small>Overall · {stored.pivot.count} → {r.count} rows. {groupChanges?'Group comparisons use aggregates, not individual receipt matches.':'Only period totals were saved. Changes within groups cannot be checked.'}</small>
            {#if r.rateCurrency && stored.pivot.rate}
              {@const cell=cellAt(r)!}
              {@const parts={numerator:cell.numerator!,denominator:cell.denominator!,count:r.count}}
              <p>Overall rate · {displayAmount(r.unit,stored.pivot.grand)} → {displayAmount(r.unit,r.grand)} · Change {percentagePoints(r.grand-stored.pivot.grand)}</p>
              {#if r.grand===stored.pivot.grand && rateChangeLabel(stored.pivot.rate.grand,parts)}<strong>{rateChangeLabel(stored.pivot.rate.grand,parts)}</strong>{/if}
              <small class="rate-components">Saved · {rateParts(r.rateCurrency,stored.pivot.rate.grand)}</small>
              <small class="rate-components">Current · {rateParts(r.rateCurrency,parts)}</small>
            {/if}
          {/if}
          {#if !changedPeriods.length}<p>{r.rateCurrency?'Period rates, components and counts match':'Period totals match'}{groupChanges?(r.rateCurrency?' and all group rates, components and counts match':' and all group values and counts match'):''}.</p>{/if}
          {#each changesOnly?changedPeriods:delta as d}
            <div class="checks">
              <span>{d.period} · {d.old===undefined?'New':displayAmount(r.unit,d.old)} → {d.next===undefined?'Missing':displayAmount(r.unit,d.next)} {d.delta===undefined?'':' · Change '+(r.rateCurrency?percentagePoints(d.delta):displayAmount(r.unit,d.delta))}</span>
              {#if r.rateCurrency && d.changed && d.delta===0 && d.oldParts && d.nextParts}<strong>{rateChangeLabel(d.oldParts,d.nextParts)}</strong>{/if}
              {#if d.next!==undefined}
                <button onclick={()=>drill('',d.period)} aria-label={'Inspect current records for '+d.period}>Current records</button>
              {/if}
            </div>
            {#if r.rateCurrency}
              <small class="rate-components">Saved · {rateParts(r.rateCurrency,d.oldParts)}</small>
              <small class="rate-components">Current · {rateParts(r.rateCurrency,d.nextParts)}</small>
            {/if}
          {/each}
          {#if groupChanges?.length}
            <header>
              <strong>Group changes · {groupChanges.length}</strong>
              {#if groupChanges.length>20}
                <button disabled={!groupPage} onclick={()=>groupPage--}>Previous changes</button>
                <span>{groupPage*20+1}–{Math.min(groupChanges.length,(groupPage+1)*20)} of {groupChanges.length}</span>
                <button disabled={(groupPage+1)*20>=groupChanges.length} onclick={()=>groupPage++}>Next changes</button>
              {/if}
            </header>
            {#each groupChanges.slice(groupPage*20,(groupPage+1)*20) as c}
              <div class="checks group-change" data-group={c.group} data-period={c.period}>
                <strong>{c.group} · {c.period}</strong>
                <span>{c.old===undefined?'New':displayAmount(r.unit,c.old)} → {c.next===undefined?'Missing':displayAmount(r.unit,c.next)}</span>
                {#if r.rateCurrency}
                  {#if c.delta!==undefined}<span>Change {percentagePoints(c.delta)}</span>{/if}
                  {#if c.delta===0 && c.oldParts && c.nextParts}<strong>{rateChangeLabel(c.oldParts,c.nextParts)}</strong>{/if}
                  <small class="rate-components">Saved · {rateParts(r.rateCurrency,c.oldParts)}</small>
                  <small class="rate-components">Current · {rateParts(r.rateCurrency,c.nextParts)}</small>
                {:else}<span>{c.oldCount??'—'} → {c.nextCount??'—'} rows</span>{/if}
                {#if c.next!==undefined}
                  <button aria-label={'Inspect '+c.group+' '+c.period+' records'} onclick={()=>drill(c.group,c.period)}>Current records</button>
                {:else}<span>No current records</span>{/if}
              </div>
            {/each}
          {/if}
        </section>
      {/if}
      {#if rows.length}
        <aside aria-label="Source records" bind:this={evidence} tabindex="-1">
          {#if rangeLabel}<p>{coverage} · {rangeLabel}</p>{/if}
          <strong>{rowLabel} · {rows.length} {rows.length===1?'record':'records'}</strong>
          {#if r.rateCurrency}<p>{rowRate} · Input scale: {r.plan.scale}</p>{/if}
          <button onclick={closeRows}>Close records</button>
          {#if onPublish||onInsertSnapshot}
            <button bind:this={exportRecordsButton} disabled={!allowDrillExport} aria-expanded={!!currentRecordsExport} onclick={openRecordsExport}>Export records…</button>
            {#if !allowDrillExport}<small>Close Data export to review these records.</small>{/if}
            {#if recordsExportError}<p role="alert">{recordsExportError}</p>{/if}
          {/if}
          {#if currentRecordsExport}
            {#key currentRecordsExport}
              <div bind:this={drillExportReview} tabindex="-1" role="group" aria-label="Source records export review" class="records-export">
                <DataExport snapshot={currentRecordsExport.snapshot} capturedInput={currentRecordsExport.input} currentInput={exportInput}
                  currentCount={rows.length} currentSelectedCount={0} {onPublish} {onInsertSnapshot} onClose={()=>closeRecordsExport(true)}/>
              </div>
            {/key}
          {/if}
          <button disabled={!page} onclick={()=>page--}>Previous records</button><button disabled={(page+1)*25>=rows.length} onclick={()=>page++}>Next records</button>
          <div class="scroll"><table><thead><tr><th>Source row</th>{#if r.rateCurrency}<th>Numerator ({r.rateCurrency})</th><th>Denominator ({r.rateCurrency})</th>{/if}{#if r.adjustments}<th>Adjustment rule</th><th>Calculated amount</th>{/if}{#each names as n}<th>{n}</th>{/each}</tr></thead>
            <tbody>{#each rows.slice(page*25,page*25+25) as index}{@const fields=table.rows[index]}<tr><td>{index+2}</td>
              {#if r.rateCurrency}<td>{displayAmount(r.rateCurrency,pivotAmount(fields[names.indexOf(r.plan.measure)].value,r.plan.scale,index+2))}</td><td>{displayAmount(r.rateCurrency,pivotAmount(fields[names.indexOf(r.plan.denominator!)].value,r.plan.scale,index+2))}</td>{/if}
              {#if r.adjustments}<td>{r.adjustments.applied[index]?'Applied':'Skipped'}</td><td>{displayAmount(r.unit,r.adjustments.values[index])}</td>{/if}
              {#each fields as f}<td>{f.value}</td>{/each}</tr>{/each}</tbody>
          </table></div>
        </aside>
      {/if}
      {#if scope && stored.id}
        <p>A check is already saved for this file. Clear filters and selections to review it.</p>
      {:else if scope && token && path && !confirmation}
        {#if pickingRange}
          <fieldset bind:this={reviewBox} disabled={busy}>
            <legend>Which rows should be used next time?</legend>
            <label class="pair"><input type="radio" bind:group={rangeChoice} value="filter" disabled={scope.selection}/>Repeat current filters</label>
            <small>{scope.selection?'A selection requires exact IDs.':'Include new matching rows and drop those that no longer match.'}</small>
            <label class="pair"><input type="radio" bind:group={rangeChoice} value="ids" disabled={scope.count>500}/>Keep these exact IDs</label>
            <small>{scope.count>500?'Select up to 500 records for exact IDs.':'Use only these records. A missing ID stops the check.'}</small>
            <div>
              <button disabled={!rangeChoice} onclick={prepareRange}>Review range</button>
              <button onclick={()=>{pickingRange=false;rangeChoice=undefined;error=''}}>Cancel</button>
            </div>
            {#if error}<small>{error}</small>{/if}
          </fieldset>
        {:else}
          <button disabled={busy} onclick={()=>{pickingRange=true;rangeChoice=undefined;bound=undefined;void showReview()}}>Keep this check…</button>
        {/if}
      {:else if !scope && (stored.state==='none'||delta)}
        <button disabled={busy} onclick={()=>{name=stored.pivot?.name??'';previewOffset=0;includeGroups=stored.pivot?.version===3&&!invalidGroup;confirmation=delta?'replace':'keep';void showReview()}}>{delta?'Review updated pivot':'Save pivot…'}</button>
      {:else if !scope && !token}<small>Save the source file first to keep this method.</small>{/if}
    {/if}
    {#if confirmation}
      <div bind:this={reviewBox}>
      {#if confirmation!=='forget'}
        {#each reviewed as [from,to]}<p>Update column · {from} → {to}</p>{/each}
        {#if chartBy==='group'}<p>Reopens by {bucket} for {includeGroups&&chartGroup?chartGroup:'all groups'}. The group comparison is temporary.</p>{/if}
        {#if bound}
          <p>{describe(bound.policy)} · {coverage}. {bound.policy.kind==='filter'?'The filter text and any rule values':'The listed record IDs'} will be encrypted and saved in this profile. {#if !preview?.rate}Hearth 0.1.31 and earlier cannot reopen this check.{/if}</p>
          {#if bound.policy.kind==='ids'}
            <details><summary>Review IDs saved in this profile</summary><ul class="scroll">{#each bound.policy.ids as id}<li>{id}</li>{/each}</ul></details>
          {/if}
        {/if}
        <label>Pivot name<input maxlength="80" disabled={busy||!!stored.rangePolicy&&!preview?.rate} readonly={confirmation==='replace'&&!!preview?.rate} bind:value={name}/></label>
        {#if preview?.rate}
          {@const values=preview.rate}
          {@const method=preview.recipe}
          <p>Review weighted rate · {method.measure} / {method.denominator} · {values.currency} · Input scale {method.scale} · {method.group} by {bucket} of {method.period} · ID {method.id} · Currency column {method.currency}</p>
          <p>Source · {path?.split(/[\\/]/).pop()} · {preview.count} of {rowCount(table.rows.length)}</p>
          <div class="scroll">
            <table aria-label="Saved period rate values">
              <thead><tr><th>Period</th><th>Rate</th><th>Numerator ({values.currency})</th><th>Denominator ({values.currency})</th><th>Records</th></tr></thead>
              <tbody>
                {#each preview.periods as period,i}
                  <tr><td>{period}</td><td>{displayAmount(preview.unit,preview.totals[i])}</td><td>{displayAmount(values.currency,values.periods[i].numerator)}</td><td>{displayAmount(values.currency,values.periods[i].denominator)}</td><td>{rowCount(values.periods[i].count)}</td></tr>
                {/each}
                <tr><th>Overall</th><td>{displayAmount(preview.unit,preview.grand)}</td><td>{displayAmount(values.currency,values.grand.numerator)}</td><td>{displayAmount(values.currency,values.grand.denominator)}</td><td>{rowCount(values.grand.count)}</td></tr>
              </tbody>
            </table>
          </div>
          <p>Hearth 0.1.38 and earlier cannot reopen this saved rate.</p>
        {/if}
        <label class="pair"><input type="checkbox" disabled={busy||invalidGroup} onchange={showReview} bind:checked={includeGroups}/>Remember group amounts and counts</label>
        {#if invalidGroup}<p>Only totals can be saved. Group names must be trimmed, in Unicode NFC form and at most 160 characters long.</p>{/if}
        {#if report && preview?.version===3}
          {@const method=preview.recipe}
          <p>Save {report.groups.length} group names, {preview.rate?'rates, numerator and denominator totals':'amounts'} and row counts by {bucket}, plus the chart choice ({chartGroup||'All groups'}). No individual rows are saved. {#if !preview.rate}Hearth 0.1.24 and earlier cannot reopen this method.{/if}</p>
          <details ontoggle={event=>{if(event.currentTarget.open)event.currentTarget.scrollIntoView({block:'start'})}}>
            <summary>Review saved values · {preview.breakdown.length} cells</summary>
            <p>{method.op} {method.measure} {preview.rate?' / '+method.denominator:''} {method.adjust?method.operator+' '+method.adjust:''} {method.when?'when adjustment is '+method.when:''} · {method.scale} · {method.group} by {method.period} · ID {method.id} · {method.currency}{#if !preview.rate} · Confirm completeness again on replay{/if}</p>
            {#if preview.breakdown.length>100}
              <div class="checks">
                <button disabled={!previewOffset} onclick={()=>previewOffset-=100}>Previous values</button>
                <span aria-live="polite">Values {previewOffset+1}–{Math.min(previewOffset+100,preview.breakdown.length)} of {preview.breakdown.length}</span>
                <button disabled={previewOffset+100>=preview.breakdown.length} onclick={()=>previewOffset+=100}>Next values</button>
              </div>
            {/if}
            <div class="scroll">
              <table aria-label="Saved group values">
                <thead><tr><th>{method.group}</th><th>{method.period}</th><th>{preview.rate?'Rate':'Value'}</th>{#if preview.rate}<th>Numerator ({preview.rate.currency})</th><th>Denominator ({preview.rate.currency})</th>{/if}<th>Records</th></tr></thead>
                <tbody>
                  {#each preview.breakdown.slice(previewOffset,previewOffset+100) as cell}
                    <tr><td>{cell.group}</td><td>{cell.period}</td><td>{displayAmount(preview.unit,cell.value)}</td>{#if preview.rate}<td>{displayAmount(preview.rate.currency,cell.numerator!)}</td><td>{displayAmount(preview.rate.currency,cell.denominator!)}</td>{/if}<td>{preview.rate?rowCount(cell.count):cell.count+' rows'}</td></tr>
                  {/each}
                  {#if !preview.rate}
                  {#each preview.periods as period,i}
                    <tr><th>All groups</th><td>{period}</td><td>{displayAmount(preview.unit,preview.totals[i])}</td><td>—</td></tr>
                  {/each}
                  <tr><th>Overall</th><td>All periods</td><td>{displayAmount(preview.unit,preview.grand)}</td><td>{preview.count} rows</td></tr>
                  {/if}
                </tbody>
              </table>
            </div>
          </details>
        {:else if stored.pivot?.version===3}
          <p>Replacing this baseline will remove the saved group breakdown and chart choice.</p>
        {:else}
          <small>Totals alone can hide changes that cancel each other out.</small>
        {/if}
        {#if preview?.rate}
          <p>Store this recipe, field names and types, file fingerprints, reviewed rates and component totals, currency and counts encrypted in this profile. No individual rows are saved. This replaces the reviewed baseline only after confirmation. Source records stay unchanged.</p>
        {:else}<p>Store this recipe, field names and types, file fingerprints, {bucket}ly amounts, count and overall value encrypted in this profile. This replaces the reviewed baseline only after confirmation. Source records stay unchanged.</p>{/if}
      {:else}<p>Forget the saved method and totals? Your source stays unchanged.</p>{/if}
      <button disabled={busy||running||(!name.trim()&&confirmation!=='forget')} onclick={()=>confirmation&&history(confirmation)}>{confirmation==='forget'?'Confirm forget':confirmation==='replace'?'Confirm update':'Keep pivot privately'}</button>
      <button disabled={busy} onclick={()=>confirmation=null}>Cancel</button>
      </div>
    {/if}
  {/if}
</section>
<style>
  .saved-steps{margin:6px 0 8px;padding-left:24px;font-size:0.875rem;line-height:1.35}
  .saved-steps li{margin:3px 0}
  .group-change{border-top:1px solid var(--line);padding:5px 0}
  .pivot{background:white;border-block:1px solid var(--line);padding:12px 18px;overflow:auto;max-height:63vh;flex-shrink:0;overflow-wrap:anywhere}
  header,.ask,.fields,.pair{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  header{justify-content:space-between}
  fieldset{border:0;margin:6px 0;padding:0;min-width:0}
  .ask input{flex:1;min-width:160px}
  .fields{margin-top:8px;align-items:end}
  label{display:grid;gap:4px}
  select,input{max-width:190px;min-width:0;padding:6px}
  .ask input{max-width:none}
  .pair{display:inline-flex;margin-right:14px}
  p,figure{margin:8px 0}
  button,summary{color:var(--teal);cursor:pointer;padding:5px 8px}
  .run{color:white;background:var(--teal);border-radius:5px}
  .scroll{overflow:auto;max-height:16rem}
  table{border-collapse:collapse;min-width:55%;white-space:nowrap}
  td,th{padding:4px 10px;text-align:right;border:1px solid var(--line)}
  th{background:var(--light-teal)}
  td:first-child,th:first-child{text-align:left}
  .report-grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(390px,100%),1fr))}
  .report-grid table{width:100%}
  figure{max-width:640px;max-height:16rem;overflow:auto}
  figure label{display:flex;align-items:center;flex-wrap:wrap;margin:5px 0}
  figcaption{font-weight:600}
  .bar{display:grid;grid-template-columns:minmax(74px,24%) 1fr minmax(88px,27%);gap:8px;align-items:center;min-height:26px}
  .bar button{white-space:normal;overflow-wrap:anywhere;text-decoration:underline;padding:4px;text-align:right}
  .bar>strong{text-align:right}
  .rate-components{display:block;white-space:normal;font-weight:normal;font-size:0.75rem;line-height:1.25;color:var(--ink)}
  .track{position:relative;height:100%}
  .axis{position:absolute;top:0;bottom:0;width:1px;background:var(--ink)}
  .bar i{position:absolute;top:calc(50% - 5px);background:var(--teal);height:10px}
  .bar i.negative{background:#bb5028}
  .findings{padding:8px 12px;background:var(--light-teal);border-radius:5px;margin-bottom:8px}
  .findings small{display:block;margin-top:4px}
  .checks,.movements{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px}
  .movements{max-height:9rem;overflow:auto}
  .checks button,.movements button,.findings details button{white-space:normal;text-align:left;overflow-wrap:anywhere;text-decoration:underline}
  .checks button:disabled{text-decoration:none}
  aside{padding:6px 0}
  .records-export{min-width:0;max-width:100%}
</style>
