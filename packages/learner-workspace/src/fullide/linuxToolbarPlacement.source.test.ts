import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {describe,it} from 'vitest';
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8');
describe('FullIDE Linux control placement',()=>{
 it('routes one existing switch to the top-level header near Save As',()=>{
  const header=read('./IdeHeader.tsx'),ide=read('./FullIDE.tsx'),pane=read('./panes/IdeEditorPane.tsx'),runner=read('../runner/CodeRunner.tsx');
  assert.ok(header.indexOf('data-testid="fullide-linux-control-host"')<header.indexOf('{showSaveAs && !conflict ? ('));
  assert.match(ide,/linuxControlHostRef=\{unifiedTerminalOutput \? undefined : setLinuxControlHost\}/);
  assert.match(pane,/linuxControlHost=\{linuxControlHost\}/);
  assert.equal((runner.match(/data-testid="linux-full-privileges-toggle"/g)||[]).length,1);
  assert.match(runner,/createPortal\(fullPrivilegesButton, props\.linuxControlHost\)/);
  assert.match(runner,/props\.linuxControlHost === undefined \? fullPrivilegesButton : null/);
 });
 it('does not silently label the old disposable lab a persistent profile',()=>{
  const runner=read('../runner/CodeRunner.tsx');
  assert.match(runner,/Toggle full privileges for a disposable Linux lab/);
  assert.match(runner,/disabled=\{disabled \|\| readOnly \|\| \(!ownershipReady && !fullPrivileges\)\}/);
 });
});
