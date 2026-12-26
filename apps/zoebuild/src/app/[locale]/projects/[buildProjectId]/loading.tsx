/** Static route boundary. No account, project data, preview or editor imports. */
export default function WorkspaceLoading(){
  return <main aria-busy="true" style={{minHeight:"100dvh",display:"grid",gridTemplateRows:"56px 1fr",background:"var(--zb-surface, Canvas)"}}>
    <header style={{display:"flex",alignItems:"center",paddingInline:24,borderBottom:"1px solid color-mix(in srgb, currentColor 12%, transparent)"}}>
      <strong>ZoeBuild</strong>
    </header>
    <div role="status" style={{placeSelf:"center",fontSize:15}}>Opening workspace…</div>
  </main>;
}
