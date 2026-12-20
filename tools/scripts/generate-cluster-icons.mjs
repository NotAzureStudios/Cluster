/**
 * Icon-catalog compiler: one family for the whole app. Every semantic Cluster
 * icon is a local Tabler glyph, the same set the icon picker offers for
 * folders, projects, departments and chats, so app icons and chosen icons
 * always match. No remote assets; a missing glyph fails the build.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const requireRenderer = createRequire(path.join(root,'packages/renderer/package.json'));
// Semantic name -> Tabler glyph.
export const tablerNames = {"activity": "activity","archive": "archive","audio": "headphones","bell": "bell","calendar": "calendar","check": "check","chevron-down": "chevron-down","chevron-left": "chevron-left","chevron-right": "chevron-right","chevron-up": "chevron-up","clock": "clock","close": "x","cloud": "cloud","cloud-off": "cloud-off","code": "code","copy": "copy","comment": "message-circle","download": "download","drag": "grip-vertical","eyedropper": "color-picker","file": "file","folder": "folder","forward": "player-track-next","fullscreen": "maximize","game": "device-gamepad-2","grid": "layout-grid","home": "home","image": "photo","inventory": "package","keyboard": "keyboard","library": "books","link": "link","list": "list","lock": "lock","menu": "menu-2","minus": "minus","minimize": "minimize","model": "cube","more": "dots","mute": "volume-off","next": "player-skip-forward","note": "notes","operations": "adjustments-horizontal","packet": "files","pages": "files","palette": "palette","panel-close": "layout-sidebar-right-collapse","panel-open": "layout-sidebar-right-expand","pause": "player-pause","pdf": "file-type-pdf","pin": "pin","play": "player-play","playlist": "playlist","plus": "plus","previous": "player-skip-back","print": "printer","project": "stack-2","refresh": "refresh","reset": "rotate","rewind": "player-track-prev","rotate": "rotate-clockwise","search": "search","settings": "settings","spark": "sparkles","speed": "gauge","star": "star","star-filled": "star-filled","sync": "refresh","text": "file-text","ticket": "ticket","timeline": "timeline","tools": "tool","trash": "trash","upload": "upload","user": "user","users": "users","video": "video","volume": "volume","warning": "alert-triangle","work": "briefcase","zoom-in": "zoom-in","zoom-out": "zoom-out","pointer": "pointer","pen": "pencil","eraser": "eraser","square": "square","circle": "circle","diamond": "diamond","sticky": "note","arrow": "arrow-up-right","line": "line","chart": "chart-bar","type": "typography","undo": "arrow-back-up","redo": "arrow-forward-up","book": "book","board": "layout-kanban","records": "id-badge-2","whiteboard": "chalkboard","info": "info-circle","shapes": "shape","frame": "frame","mail": "mail","phone": "phone","globe": "world","discord": "brand-discord"};
const names = Object.keys(tablerNames);
function getCollection(prefix) {
  // Node resolves the pinned dependency from the root workspace after npm install.
  const packagePath = `@iconify-json/${prefix}/icons.json`;
  let filepath;
  try { filepath=requireRenderer.resolve(packagePath); }
  catch { filepath=require.resolve(packagePath); }
  return JSON.parse(fs.readFileSync(filepath,'utf8'));
}
function expand(collection, name, depth=0){
  if(depth>4)return null;
  let icon=collection.icons?.[name];
  if(!icon && collection.aliases?.[name]){
    const alias=collection.aliases[name];
    const parent=expand(collection,alias.parent,depth+1);
    if(!parent)return null;
    // Aliases with transforms must not be flattened into incorrect artwork.
    if(alias.rotate || alias.hFlip || alias.vFlip) return null;
    icon={...parent,...alias,body:parent.body};
  }
  if(!icon?.body)return null;
  return {body:icon.body,width:icon.width??collection.width??24,height:icon.height??collection.height??24};
}
function compile(tabler){
  const catalog={};const missing=[];
  for(const name of names){
    const data=expand(tabler,tablerNames[name]);
    if(data)catalog[`tabler:${name}`]=data;else missing.push(`${name}=${tablerNames[name]}`);
  }
  return {catalog,missing};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const iconComponent = fs.readFileSync(path.join(root,'packages/renderer/src/components/ClusterIcon.tsx'),'utf8');
  const exportedNames = iconComponent.match(/export type ClusterIconName\s*=([\s\S]*?);/)?.[1];
  if (!exportedNames) throw Error('ClusterIconName type was not found');
  const semanticNames = [...exportedNames.matchAll(/\| \"([^\"]+)\"/g)].map(match=>match[1]);
  const typeGap = semanticNames.filter(name=>!names.includes(name));
  const generatorGap = names.filter(name=>!semanticNames.includes(name));
  if(typeGap.length||generatorGap.length)throw Error(`Semantic/icon catalog drift: missing=${typeGap} obsolete=${generatorGap}`);
  const compiled=compile(getCollection('tabler'));
  if(compiled.missing.length)throw Error(`Missing Tabler glyphs: ${compiled.missing.join(', ')}`);
  const output=path.join(root,'packages/renderer/src/components/icon-catalog.generated.json');
  fs.writeFileSync(output,JSON.stringify(Object.fromEntries(Object.entries(compiled.catalog).sort(([a],[b])=>a.localeCompare(b))))+'\n');
  console.log(JSON.stringify({output,icons:Object.keys(compiled.catalog).length}));
}
export {compile,expand,names};
