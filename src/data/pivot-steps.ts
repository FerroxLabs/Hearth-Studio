import {schemaColumns,type PivotBaseline} from './pivot'
import type {RangePolicy} from './pivot-range'

// Describe the saved recipe using the saved schema, independently of current field order.
export function pivotSteps(baseline:PivotBaseline,policy?:RangePolicy,sourceCount?:number):string[]{
  const {recipe,unit,rate,version}=baseline
  const numeric=recipe.op!=='count'&&recipe.op!=='distinct'
  const unavailable=['Saved field types could not be verified. Restore the original saved schema before rechecking.']
  let types:ReturnType<typeof schemaColumns>
  try{types=schemaColumns(baseline.schema)}catch{return unavailable}
  const roles=[recipe.id,recipe.group,recipe.period,...(recipe.op==='count'?[]:[recipe.measure]),
    ...(numeric?[recipe.currency,...(recipe.op==='rate'?[recipe.denominator??'']:recipe.adjust?[recipe.adjust]:[])]:[])]
  if(roles.some(role=>!types.has(role))||new Set(roles).size!==roles.length)return unavailable
  const field=(name:string)=>`${name} (${types.get(name)})`
  const comparison=version===3?'period totals and group values and row counts':'period totals only'
  let scope='All current rows'
  if(policy?.kind==='ids')scope=`Only the ${policy.ids.length} exact saved IDs. Stop if an ID is missing or changed`
  if(policy?.kind==='filter'){
    const rule=policy.rule
    const conditions=[policy.term?`any field contains “${policy.term}” (ignoring case)`:'',rule?`${rule.column} (${rule.type}) ${rule.op==='blank'?'is blank':`${{eq:'=',lt:'<',gt:'>'}[rule.op]} “${rule.value}”`}`:''].filter(Boolean)
    scope=`Repeat saved filters where ${conditions.join(' and ')}. Include new matching rows and drop rows that no longer match`
  }
  const savedCount=sourceCount!==undefined&&policy?`${baseline.count} of ${sourceCount} rows`: `${baseline.count} rows`
  const steps=[`${scope}. Saved coverage is ${savedCount}. Record ID is ${field(recipe.id)}. Check IDs are present and unique.`]
  if(recipe.op==='count')steps.push('Use each included row as one record.')
  else if(recipe.op==='distinct')steps.push(`Use distinct values of ${field(recipe.measure)} (trimmed and Unicode normalized). Stop if a value is blank.`)
  else if(rate)steps.push(`Use numerator ${field(recipe.measure)} and denominator ${field(recipe.denominator!)}. Every denominator must be positive.`)
  else {
    const measure=field(recipe.measure)
    if(recipe.adjust){
      const condition=recipe.when?` only when the raw adjustment is ${recipe.when}. Otherwise keep the measure`: ' for every row'
      steps.push(`Calculate ${measure} ${recipe.operator} ${field(recipe.adjust)}${condition}. Validate both amounts even when skipping the adjustment.`)
    }else steps.push(`Use ${measure} as the row amount.`)
  }
  if(numeric){
    const currency=rate?.currency??unit
    const scale=recipe.scale==='cents'?'Integer cents (signed whole numbers already in minor units)':'Decimal units (signed amounts with up to two decimal places, converted to integer minor units × 100)'
    steps.push(`Input scale is ${scale}. Currency column ${field(recipe.currency)} must contain one currency matching saved ${currency}. Check that the current file uses the saved scale.`)
  }
  const bucket=recipe.bucket??'month'
  steps.push(`Group by ${field(recipe.group)} and calendar ${bucket} of ${field(recipe.period)} (YYYY-MM or YYYY-MM-DD).`)
  const aggregation={sum:'Sum the row amounts',mean:'Mean of row amounts, rounded to the nearest minor unit (ties away from zero)',min:'Minimum row amount',max:'Maximum row amount',count:'Count rows',distinct:'Count distinct values',rate:'Weighted rate equals sum numerator ÷ sum denominator × 100, rounded to 0.01 percentage point (ties away from zero)'}[recipe.op]
  steps.push(`${aggregation} for each group, period and the overall result (${unit}). Recipe operation ${recipe.op}, version ${recipe.version}.`)
  const coverage=rate?(version===3?'period and group rates, component totals and row counts':'period rates, component totals and row counts'):comparison
  steps.push(`Compare ${coverage} with saved values (baseline version ${version}). Identify new or missing periods. Comparisons use aggregates. ${version===3?`Chart · ${baseline.chartGroup||'All groups'}.`:''}`.trim())
  return steps
}
