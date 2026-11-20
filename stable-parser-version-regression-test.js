'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert');
const s=fs.readFileSync(path.join(__dirname,'V153-Engine/src/react-application.js'),'utf8');
assert(s.includes("j.ok === true && String(j.version||'').trim() && j.installationId === parserInstallationId()"),
  'Probe must accept a version label change when installationId matches');
assert(!s.includes("String(j.version||'') === EMBEDDED_PARSER_VERSION"),
  'Probe must not require exact parser version equality');
assert(s.includes('for (const candidatePort of listeningPorts())'),
  'Must discover and reuse an existing compatible local parser before spawning another');
assert(s.includes('keeping Bot version '+"'+EMBEDDED_PARSER_VERSION+"),
  'Must retain Bot version label when reusing a newer parser');
console.log('Stable version + compatible parser reuse regression: PASS');
