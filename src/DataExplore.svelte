<script lang="ts">
  import { typedValue, type ColumnType, type DataProfile, type TypedFilter, type TypeChoices } from "./data/explore";
  import type { DataTable } from "./data/delimited";
  let { text, kind, onAnalyze, count, table, overrides, rule, revision, onType, onFilter, onClose }: {
    text:string; kind:string; onAnalyze?:()=>void; count:number; table: DataTable; overrides: TypeChoices; rule: TypedFilter | null; revision: number;
    onType(column: number, type: ColumnType | "auto"): void;
    onFilter(rule: TypedFilter | null): void; onClose(): void;
  } = $props();
  let profile = $state.raw<DataProfile>();
  let error = $state("");
  let column = $state(0);
  let op = $state<TypedFilter["op"]>("eq");
  let value = $state("");
  const type = $derived(overrides[column] ?? profile?.columns[column]?.type ?? "text");
  $effect(() => {
    // Transfer source bytes rather than cloning millions of parsed field objects.
    const input = { text, kind, overrides };
    profile = undefined;
    error = "";
    const worker = new Worker(new URL("./data/explore.worker.ts", import.meta.url));
    worker.onmessage = ({ data }) => { worker.terminate(); profile = data.profile; error = data.error ?? ""; };
    worker.onerror = () => { worker.terminate(); error = "The data profiler stopped."; };
    worker.postMessage(input);
    return () => worker.terminate();
  });
</script>
<section aria-label="Explore data">
  <header><strong>Explore data</strong> <button type="button" onclick={onClose}>Close Explore</button></header>
  <div class="coverage">
    <span>Explore profiles all {table.rows.length.toLocaleString()} source rows, even when filtered.</span>
    {#if onAnalyze}<button type="button" class="primary" disabled={!count} onclick={onAnalyze}>Analyze {count.toLocaleString()} {count===1?'row':'rows'} for totals</button>{/if}
  </div>
  <div class="filters">
    <label>Filter column <select bind:value={column}>
      {#each table.header as field, i}<option value={i}>{field.value}</option>{/each}
    </select></label>
    <label>Condition <select bind:value={op}>
      <option value="eq">Equals</option><option value="lt">Less than</option><option value="gt">Greater than</option><option value="blank">Is blank</option>
    </select></label>
    {#if op !== "blank"}<label>Filter value <input bind:value placeholder={type === "date" ? "YYYY-MM-DD" : ""}/></label>{/if}
    <button type="button" onclick={() => onFilter({column, op, value})} disabled={!profile || op !== "blank" && typedValue(value, type) === undefined}>Apply typed filter</button>
    {#if rule}<button type="button" onclick={() => onFilter(null)}>Clear typed filter</button>{/if}
  </div>
  {#if rule}<p role="status">Typed filter on {table.header[rule.column]?.value}</p>{/if}
  {#if error}<p role="alert">{error}</p>
  {:else if !profile}<p role="status">Profiling source rows…</p>
  {:else}
    <p>Profile covers {profile.coverage} of {table.rows.length} source rows. {profile.duplicates} duplicate rows{profile.duplicateRows.length ? " · example source rows " + profile.duplicateRows.join(", ") : ""}.</p>
    <div class="profile"><table>
      <thead><tr><th scope="col">Column</th><th scope="col">View type</th><th scope="col">Blanks</th><th scope="col">Distinct</th><th scope="col">Exceptions</th><th scope="col">Range</th><th scope="col">Sum candidate</th></tr></thead>
      <tbody>
        {#each profile.columns as stats, i}
          <tr>
            <th scope="row">{table.header[i].value}</th>
            <td><select aria-label={"View type for " + table.header[i].value} value={overrides[i] ?? "auto"}
              onchange={event => onType(i, event.currentTarget.value as ColumnType | "auto")}>
              <option value="auto">Auto ({stats.type})</option><option value="text">Text</option><option value="number">Number</option><option value="date">ISO date</option>
            </select></td>
            <td>{stats.blanks}{stats.blankRows.length ? " · rows " + stats.blankRows.join(", ") : ""}</td>
            <td>{stats.distinct}</td>
            <td>{stats.exceptions}{stats.exceptionRows.length ? " · rows " + stats.exceptionRows.join(", ") : ""}</td>
            <td>{stats.min === undefined ? "—" : stats.min + " (row " + stats.minRow + ") to " + stats.max + " (row " + stats.maxRow + ")"}</td>
            <td>{stats.measure ?? "—"}</td>
          </tr>
        {/each}
      </tbody>
    </table></div>
  {/if}
</section>
<style>
  .coverage{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:.6rem 0;color:var(--muted)}
  section { margin:1rem; padding:1rem; border:1px solid var(--line); border-radius:.5rem }
  header, .filters { display:flex; flex-wrap:wrap; gap:.7rem; align-items:center }
  header { justify-content:space-between }
  label { display:grid; gap:.2rem }
  .profile { overflow:auto }
  table { border-collapse:collapse; width:100% }
  th,td { padding:.25rem .5rem; border:1px solid var(--line); text-align:left }
</style>
