const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {tmpdir}=require("node:os");
const {decide,inspect}=require("../watch");
const issue={repository:"store/cart",number:4,title:"Checkout rounding",body:"1.005 expected 1.01",source:"sample"};
test("a known issue maps to a reviewed suite and supports a supplied seed",()=>{
 assert.equal(decide({...issue,body:"seed: 20"}).seed,20);
 assert.equal(decide({...issue,title:"Coupon expired",body:""}).caseId,"expiry-boundary");
 assert.equal(decide({...issue,title:"Empty cart",body:""}).caseId,"empty-basket");
});
test("unrelated or mixed reports require a decision",()=>{
 for(const title of ["Tracking","Rounding and coupon expiry"]){
  assert.equal(decide({...issue,title,body:""}).status,"needs-review");
 }
});
test("resume reads the original trials and a changed report gets its own key",t=>{
 const dir=fs.mkdtempSync(path.join(tmpdir(),"afterhours-"));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const saved=inspect(issue,dir,{park:true});
 assert.equal(saved.status,"parked");
 const resumed=inspect(issue,dir);
 assert.equal(resumed.status,"ready-for-review");
 assert.deepEqual(resumed.original,saved.original);
 assert.deepEqual(inspect(issue,dir),resumed);
 const changed=inspect({...issue,body:"seed 16"},dir);
 assert.notEqual(resumed.fingerprint,changed.fingerprint);
});
test("passing control cannot produce a proposed fix",t=>{
 const dir=fs.mkdtempSync(path.join(tmpdir(),"afterhours-"));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const out=inspect({...issue,title:"Empty basket",body:""},dir);
 assert.equal(out.status,"not-reproduced");
 assert.equal(out.patch,undefined);
});
