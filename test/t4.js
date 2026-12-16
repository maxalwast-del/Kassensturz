// Budgetmonat: Gehalt am 27.11. und Ausgaben ab 26.11. zählen zum Dezember
const C=require('../src/core.js'), cats=C.CATEGORIES;
const tx=(date,amount,cat)=>({date,amount,cat,counterparty:'',purpose:''});
const L=[tx('2026-11-20',-50,'lebensmittel'),tx('2026-11-26',-30,'lebensmittel'),tx('2026-11-27',3000,'gehalt'),tx('2026-12-20',2900,'gehalt'),tx('2026-12-10',-100,'shopping'),tx('2026-12-27',-10,'restaurant')];
C.setMonthStart(26);
const ok=(c,m)=>{console.log((c?'OK  ':'FAIL')+' '+m); if(!c) process.exitCode=1;};
ok(C.monthStats(L,'2026-11',cats).income===0,'Nov: Gehalt vom 27.11. zählt nicht mehr im November');
ok(C.monthStats(L,'2026-12',cats).income===3000,'Dez: Gehalt vom 27.11. ist Dezember-Budget');
ok(C.monthStats(L,'2026-12',cats).expense===130,'Dez: Ausgaben 26.11.–25.12. (30+100)');
ok(C.monthStats(L,'2027-01',cats).income===2900,'Jan: vorgezogenes Weihnachtsgehalt (20.12.) zählt zum Januar');
ok(C.monthStats(L,'2027-01',cats).expense===10,'Jan: Ausgabe vom 27.12. zählt zum Januar');
ok(JSON.stringify(C.period('2026-12'))==='{"start":"2026-11-26","end":"2026-12-25"}','Zeitraum Dezember = 26.11.–25.12.');
C.setMonthStart(1);
ok(C.monthStats(L,'2026-11',cats).income===3000,'Kalendermonat unverändert');
// Einnahmen-Logik
C.setMonthStart(1);
const base=C.CATEGORIES;
const L2=[tx('2026-10-01',-900,'wohnen'),tx('2026-10-02',450,'wohnen'),tx('2026-10-27',3000,'gehalt'),tx('2026-10-10',20,'erstattung'),tx('2026-10-11',50,'einnahmen')];
let s=C.monthStats(L2,'2026-10',base);
ok(s.expense===450 && s.byCat.wohnen===450,'Eingang in Ausgaben-Kategorie verringert die Ausgabe (900-450)');
ok(s.income===3070,'Gehalt + Erstattung + Sonstige = 3070');
const off=base.map(c=>c.id==='erstattung'?{...c,offset:true}:c.id==='einnahmen'?{...c,counts:false}:c);
s=C.monthStats(L2,'2026-10',off);
ok(s.income===3000 && s.expense===430,'Erstattung mindert Ausgaben, Sonstige Einnahmen ausgeschaltet');
const r=[{match:'MITBEWOHNER',cat:'wohnen',sign:1}];
ok(C.autoCategory({counterparty:'Mitbewohner Test',purpose:'Miete',amount:450,type:''},{rules:r})==='wohnen','Regel nur für Eingänge greift');
ok(C.autoCategory({counterparty:'Mitbewohner Test',purpose:'Pizza',amount:-20,type:''},{rules:r})!=='wohnen','… aber nicht für Ausgänge');
