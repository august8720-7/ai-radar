// Stream isolated, local match decisions. The child is not given any vendor credentials.
import {createInterface} from 'node:readline';
import {judge} from './static/alerts.mjs';

const lines=createInterface({input:process.stdin, crlfDelay:Infinity});
for await (const line of lines){
  try{
    const {rules,rows}=JSON.parse(line);
    process.stdout.write(JSON.stringify({ok:true,decisions:judge(rules,rows)})+'\n');
  }catch{process.stdout.write('{"ok":false}\n')}
}
