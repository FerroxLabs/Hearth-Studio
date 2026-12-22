// Keep the exact decimal from the worker, including values beyond safe Number precision.
export function amount(value:string,unit?:string){
  const [whole,fraction='']=value.replace(/^-/,'').split('.')
  const grouped=whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')
  const symbol=unit==='USD'||unit==='$'?'$':unit==='EUR'||unit==='€'?'€':unit==='GBP'||unit==='£'?'£':''
  const decimals=symbol?fraction.padEnd(2,'0'):fraction
  return (value.startsWith('-')?'−':'')+symbol+grouped+(decimals?'.'+decimals:'')+(!symbol&&unit?' '+unit:'')
}
