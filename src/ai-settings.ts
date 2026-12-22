export type Provider = 'flux'|'anthropic'|'ollama'
export type Settings = {
  provider:Provider|null;model:string;maxChars:number;maxOutputTokens:number;generation:string
  hasKey:boolean;checkedAt?:number
}
export type Model = {id:string;label:string}
export type SettingsAPI = {
  settings():Promise<Settings>
  configure(options:{expectedGeneration?:string;provider:Provider|null;model?:string;key?:string;maxChars?:number;maxOutputTokens?:number}):Promise<Settings>
  models(options:{provider:Provider;key?:string}):Promise<Model[]>
}
export const providerName=(p:Settings['provider'])=>p==='flux'?'Flux Router':p==='anthropic'?'Anthropic':p==='ollama'?'Ollama':'No provider connected'

// New setups only. Connected profiles retain their exact approved ceilings.
export const recommendedInput = 64000
export const recommendedOutput = 2048
