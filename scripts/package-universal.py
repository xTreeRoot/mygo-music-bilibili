#!/usr/bin/env python3
"""Build one public-file-only plugin ZIP for desktop, iOS, Android and NAS."""
from pathlib import Path
import argparse,hashlib,json,os,shutil,subprocess,tempfile,zipfile
root=Path(__file__).resolve().parents[1]
p=argparse.ArgumentParser();p.add_argument('--esbuild',default=os.environ.get('ESBUILD_BIN','esbuild'));args=p.parse_args()
manifest=json.loads((root/'plugin.json').read_text());output=root/'dist';output.mkdir(exist_ok=True)
# Resolve only public source files in this repository. No account/runtime data.
entry=root/manifest.get('main','index.js')
with tempfile.TemporaryDirectory(prefix='.universal-',dir=output) as tmp:
 tmp=Path(tmp);bundle=tmp/'index.js'
 subprocess.run([args.esbuild,str(entry),'--bundle','--format=esm','--platform=neutral','--target=es2020','--legal-comments=inline','--outfile='+str(bundle)],cwd=root,check=True)
 manifest['main']='index.js'
 payload={'plugin.json':(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n').encode(),'index.js':bundle.read_bytes()}
 for name in ['README.md','LICENSE','LICENSE.txt','NOTICE','NOTICE.md','THIRD_PARTY_NOTICES.md','web-reference.LICENSE','qrc-des.LICENSE','qrc-pako.LICENSE','PyBodian-reference.LICENSE']:
  path=root/name
  if path.is_file():payload[name]=path.read_bytes()
 for folder in ['locales','licenses']:
  for path in sorted((root/folder).rglob('*')):
   if path.is_file() and not path.is_symlink():payload[path.relative_to(root).as_posix()]=path.read_bytes()
 # Bundled third-party notices emitted by prebuilt/public JavaScript bundles.
 for folder in ['dist','vendor']:
  for path in sorted((root/folder).rglob('*')):
   if path.is_file() and ('LICENSE' in path.name or path.name.endswith('.LICENSE')):
    relative=(Path('licenses')/folder/path.relative_to(root/folder)).as_posix();payload[relative]=path.read_bytes()
 assert not any(name.startswith(('/', '../')) or any(part=='..' for part in Path(name).parts) for name in payload)
 source={'schemaVersion':1,'id':manifest['id'],'version':manifest['version'],'targets':['desktop','ios','android','nas'],'files':{name:hashlib.sha256(data).hexdigest() for name,data in payload.items()}}
 payload['UNIVERSAL.json']=(json.dumps(source,ensure_ascii=False,indent=2)+'\n').encode()
 archive=tmp/'plugin-universal.zip'
 with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED) as z:
  for name,data in sorted(payload.items()):
   info=zipfile.ZipInfo(name,(2026,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;info.external_attr=0o100644<<16;z.writestr(info,data)
 with zipfile.ZipFile(archive) as z:
  assert z.testzip() is None and set(z.namelist())==set(payload)
  for name,data in payload.items():assert z.read(name)==data
 destination=output/'plugin-universal.zip';archive.replace(destination)
 report={'id':manifest['id'],'version':manifest['version'],'path':str(destination),'bytes':destination.stat().st_size,'sha256':hashlib.sha256(destination.read_bytes()).hexdigest(),'targets':source['targets'],'files':source['files']}
 (output/'universal-package.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
 (output/'SHA256SUMS').write_text(report['sha256']+'  plugin-universal.zip\n')
 print(json.dumps(report,ensure_ascii=False,indent=2))
