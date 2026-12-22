import {native,type KeptState} from '../shell-types'

// Recheck the open file token and the exact retained record before revealing
// an updated comparison. A new disk revision needs a new explicit Resume.
export async function validateReplay(stored:KeptState,path:string|null|undefined,token:string|undefined){
  if(!native?.keptWork || !path || !token || !stored.id || stored.generation===undefined)return false
  try{
    const fresh=await native.keptWork('check',{path,token})
    return (fresh.state==='current'||fresh.state==='changed') && fresh.state===stored.state &&
      fresh.id===stored.id && fresh.generation===stored.generation
  }catch{return false}
}
