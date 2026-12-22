<script lang="ts">
  import {onMount} from 'svelte'
  import type {Doc,Proposal} from './shell-types'
  import {agentEdit,authorized,bridge,type AgentRequest} from './agent-bridge'
  let {docs,onReview,onDraft}:{
    docs:Doc[];doc:Doc;scope:string;onReview:(proposal:Proposal)=>boolean|void;
    onDraft:(name:string,text:string,background:boolean)=>void
  }=$props()

  type DraftReview = { request: AgentRequest; clientName: string; deadline: number; decide(approved: boolean): void };
  let draftReview = $state.raw<DraftReview | null>(null);
  let clock=$state(Date.now())
  $effect(()=>{
    if(!draftReview||draftReview.deadline===Number.MAX_SAFE_INTEGER)return
    clock=Date.now()
    const timer=setInterval(()=>{clock=Date.now()},250)
    return ()=>clearInterval(timer)
  })
  function showDraftDialog(dialog: HTMLDialogElement) {
    dialog.showModal();
    return { destroy() { dialog.close(); } };
  }

  $effect(()=>{
    const paths=docs.flatMap(doc=>doc.path?[doc.path]:[])
    if(navigator.platform.startsWith('Mac'))void bridge()?.studioTabs?.(paths).catch(()=>console.warn('Studio tab status unavailable'))
  })
  let prior=new Map<string,number>()
  $effect(()=>{
    const current=new Map(docs.map(d=>[d.id,d.revision] as const))
    for(const [id,revision] of prior){
      if(current.get(id)!==revision){
        bridge()?.invalidate(id,current.get(id)??null).catch(()=>console.warn('Failed to invalidate agent access'))
      }
    }
    prior=current
  })

  onMount(()=>{
    const api=bridge()
    if(!api)return
    const revoked=new Set<string>()
    const cancelled=new Set<string>()
    const stopCancellations=api.onCancelled(id=>{
      cancelled.add(id)
      window.dispatchEvent(new CustomEvent('hearth-cancelled',{detail:id}))
      if(draftReview?.request.id===id)draftReview.decide(false)
    })
    function revoke(id: string) {
      revoked.add(id);
      if (draftReview?.request.grantId === id) draftReview.decide(false);
    }
    function changed(event:Event){revoke((event as CustomEvent<string>).detail)}
    function confirmDraft(request: AgentRequest, clientName: string, expiry: number) {
      if (draftReview) return Promise.resolve(false);
      return new Promise<boolean>(resolve => {
        const timer = expiry===Number.MAX_SAFE_INTEGER ? undefined : setTimeout(() => decide(false), Math.max(0, expiry - Date.now()));
        function decide(approved: boolean) {
          clearTimeout(timer);
          draftReview = null;
          resolve(approved);
        }
        draftReview = { request, clientName, decide, deadline:expiry };
      });
    }
    window.addEventListener('hearth-revoked',changed)
    async function handle(req:AgentRequest){
      let accepted=false
      try {
        const state=await api.status()
        const grant=state.grants.find(entry=>entry.id===req.grantId)
        if(!state.enabled||!grant||cancelled.has(req.id)||revoked.has(req.grantId))return
        if(req.action==='draft'&&typeof req.text==='string'){
          const valid=(current:typeof grant|undefined)=>{
            if(!current||current.id!==req.grantId||current.client!==req.client||
               !current.actions.includes('draft')||current.expiresAt<=Date.now()||
               revoked.has(req.grantId)||cancelled.has(req.id))return false
            if(current.grantType==='draft')return req.sourceFree===true
            const source=docs.find(entry=>entry.id===req.docId)
            return !req.sourceFree&&!!source&&authorized(req,current,source,Date.now())
          }
          if(!valid(grant))return
          const name=req.name?.trim()||'Agent draft'
          const automatic=req.automaticDraft===true&&req.sourceFree===true&&grant.grantType==='draft'&&
            state.clients.some(c=>c.id===req.client&&c.connectionAccess)
          if(!automatic&&!await confirmDraft(req,state.clients.find(c=>c.id===req.client)?.name??'Paired client',Math.min(grant.expiresAt,req.expiresAt??grant.expiresAt)))return
          const updated=await api.status()
          const current=updated.grants.find(g=>g.id===req.grantId)
          if(!updated.enabled||!valid(current)||!(await api.canCreateDraft(req.id))||!valid(current))return
          onDraft(/\.(txt|md|csv|tsv)$/i.test(name)?name:name+'.md',req.text,automatic)
          accepted=true
          return
        }
        const source=docs.find(entry=>entry.id===req.docId)
        if(!source||grant.grantType==='draft'||!authorized(req,grant,source,Date.now()))return
        if(req.action==='prepare_export'){
          if(typeof req.text!=='string' || !req.format || req.expiresAt!==grant.expiresAt ||
              source.text.slice(grant.start,grant.end)!==req.text)return
          const detail={text:req.text,name:source.name,kind:source.kind,revision:req.revision,
            format:req.format,grantId:req.grantId,requestId:req.id,expiresAt:grant.expiresAt}
          accepted=!window.dispatchEvent(new CustomEvent('hearth-export-preview',{detail,cancelable:true}))
        }else{
          const proposal=agentEdit(source,req,grant)
          if(!proposal)return
          const sources=(req as AgentRequest & {sources?:{docId:string;revision:number;tool:string}[]}).sources??[]
          const guarded={...proposal,
            dependencies:sources.map(({docId,revision})=>({id:docId,revision})),
            reason:sources.length?'Agent suggestion based on '+sources.map(s=>(docs.find(d=>d.id===s.docId)?.name??'Closed source')+' revision '+s.revision+' · '+s.tool.replaceAll('_',' ')).join(', '):proposal.reason,
            actor:(state.clients.find(client=>client.id===req.client)?.name ?? "Paired client")+" · "+req.client.slice(0,8),
            agentApproval:{requestId:req.id, grantId:req.grantId, client:req.client, docId:req.docId, revision:req.revision, start:req.start!, end:req.end!},
            onApplied:()=>void api.decision(req.id,'applied',req.revision+1),
            onDeclined:()=>void api.decision(req.id,'declined'),
            onUndone:()=>void api.decision(req.id,'undone'),
            validate:()=>!cancelled.has(req.id)&&!revoked.has(req.grantId)&&docs.includes(source)&&authorized(req,grant,source,Date.now())}
          accepted=onReview(guarded)!==false
        }
      }finally{await api.reply(req.id,accepted)}
    }
    const unsubscribe=api.onRevoked(id=>window.dispatchEvent(new CustomEvent('hearth-revoked',{detail:id})))
    const release=api.onRequest(req=>{void handle(req).catch(()=>console.warn('Agent request declined'))})
    return ()=>{draftReview?.decide(false);stopCancellations();unsubscribe();release?.();window.removeEventListener('hearth-revoked',changed)}
  })
</script>


{#if draftReview}
  <dialog class="draft-review" use:showDraftDialog aria-labelledby="agent-draft-title" aria-describedby="agent-draft-summary"
    oncancel={event => { event.preventDefault(); draftReview?.decide(false); }}>
      <h2 id="agent-draft-title">Create an agent draft?</h2>
      <p id="agent-draft-summary">{draftReview.clientName} · {draftReview.request.client.slice(0,8)} requests a new unsaved draft named {draftReview.request.name || "Agent draft"}.</p>
      {#if draftReview.deadline===Number.MAX_SAFE_INTEGER}<p>Review before creating. Disconnecting cancels this draft.</p>{:else}<p>Automatically declined in {Math.max(0,Math.ceil((draftReview.deadline-clock)/1000))} seconds.</p>{/if}
      <pre>{draftReview.request.text}</pre>
      <button onclick={() => draftReview?.decide(false)}>Decline draft</button>
      <button onclick={() => draftReview?.decide(true)}>Create unsaved draft</button>
  </dialog>
{/if}

<style>
  .draft-review::backdrop { background:#0006 }
  .draft-review { background:var(--bg, #fff); color:var(--text, #18232c); border-radius:.5rem; padding:1rem; max-width:min(44rem, 100%); max-height:90vh; overflow:auto }
  .draft-review pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:40vh; overflow:auto }
  .draft-review button { margin-inline-end:.5rem }
</style>
