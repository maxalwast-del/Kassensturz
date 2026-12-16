const C=require('../src/core.js'),fs=require('fs');
for(const f of ['ing.csv','dkb.csv','dkb_alt.csv']){
 const r=C.parseBankCSV(C.decodeBytes(fs.readFileSync(require('path').join(__dirname,f))),f);
 console.log('==',f,r.ok,r.bank,r.accountName,r.iban,r.balance,r.balanceDate,r.holder,'pending',r.pending,'bad',r.bad);
 const own=new Set(['DE12500105171234567890','DE02120300000000202051']);
 for(const t of r.transactions){t.cat=C.autoCategory(t,{ownIbans:own,holders:r.holder?[C.norm(r.holder)]:['MAX MUSTER']});console.log(' ',t.date,t.amount,'|',t.counterparty,'|',C.merchantKey(t),'->',t.cat)}
}
