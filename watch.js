"use strict";
// Read issues as data. Only the small, local suite registry can execute.
const fs = require("node:fs");
const path = require("node:path");
const {createHash,randomUUID}=require("node:crypto");
const {readGithubIssue}=require("./lib/github-connector");
const E=require("./engine");
function decide(issue){
 const source=[issue.title,issue.body].join(" ").slice(0,12000);
 const rules=[
  ["checkout-rounding",/\b(round(?:ed|ing)?|cent[s]?|1\.005)\b/i],
  ["expiry-boundary",/\b(expir(?:y|es?|ation|ed|ing)|coupon boundary)\b/i],
  ["empty-basket",/\b(empty (?:basket|cart)|(?:basket|cart) is empty)\b/i]
 ];
 const matches=rules.filter(([,rx])=>rx.test(source));
 if(matches.length!==1)return {status:"needs-review",reason:"No unique supported check. Select a case manually."};
 const caseId=matches[0][0];
 const explicit=source.match(/\bseed\s*[=:]?\s*(\d+)\b/i);
 const parsed=E.parseSeed(explicit?explicit[1]:E.getCase(caseId).seed);
 if(!parsed.ok)return {status:"needs-review",reason:"Invalid seed."};
 return {status:"assigned",caseId,seed:parsed.seed};
}
function save(file,value){
 const tmp=file+"."+randomUUID();
 fs.writeFileSync(tmp,JSON.stringify(value,null,2),{mode:0o600,flag:"wx"});
 fs.renameSync(tmp,file);
}
function inspect(issue,folder,{park=false}={}){
 const route=decide(issue);
 if(route.status!=="assigned")return route;
 const {caseId,seed}=route;
 const fingerprint=createHash("sha256").update(JSON.stringify([issue.source,issue.repository,issue.number,issue.title,issue.body,caseId,seed])).digest("hex");
 fs.mkdirSync(folder,{recursive:true,mode:0o700});
 const file=path.join(folder,fingerprint+".json");
 let record;
 if(fs.existsSync(file)){
  record=JSON.parse(fs.readFileSync(file,"utf8"));
  if(record.fingerprint!==fingerprint||record.caseId!==caseId||record.seed!==seed)throw Error("Checkpoint mismatch.");
  if(record.status!=="parked")return record;
 }else{
  const original=[1,2].map(()=>E.runCheck(caseId,"buggy",seed));
  if(!original.every(r=>r.ok))throw Error("Check did not execute.");
  record={fingerprint,caseId,seed,source:issue.source,ref:issue.repository+"#"+issue.number,
   started:new Date().toISOString(),original,status:original.every(r=>!r.passed)?"parked":"not-reproduced"};
  save(file,record);
 }
 if(park||record.status!=="parked")return record;
 record.corrected=E.runCheck(caseId,"fixed",seed);
 record.status=record.corrected.ok&&record.corrected.passed?"ready-for-review":"still-failing";
 record.completed=new Date().toISOString();
 if(record.status==="ready-for-review")record.patch=E.buildPatch(caseId,false);
 save(file,record);
 return record;
}
async function main(){
 const [repo,number,...flags]=process.argv.slice(2);
 const sample=repo==="--sample";
 let issue;
 if(sample){
  require("./fixtures");
  issue=globalThis.AfterhoursFixtures.forCase(number||"checkout-rounding");
 }else{
  const result=await readGithubIssue({repo,number:Number(number)});
  if(result.gateway.viaOverride)throw Error("An override cannot serve as live connector evidence.");
  issue=result.issue;
 }
 const result=inspect(issue,path.resolve(process.env.AFTERHOURS_DATA_DIR||".afterhours","watch"),{park:flags.includes("--park")});
 console.log(JSON.stringify(result,null,2));
}
module.exports={decide,inspect};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
