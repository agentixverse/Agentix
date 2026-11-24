import json,re,glob,os,sys
src='context/reports/10.1e/native/'; dst='host-old/tests/fixtures/strategies/'
DIRS={
 "studio-rising-exit":"Buy when the close rises past 105, sell on the next close.",
 "studio-always-always":"Buy at once, sell on the next close.",
 "studio-always-never":"Buy at once and hold.",
 "studio-stop-above":"Buy at once with a stop far above the price, which is refused; sell on the next close.",
 "studio-target":"Buy at once; sell on the close that passes half the entry price.",
 "studio-quote-pass":"Buy when the bid is above zero; a test can't give a quote, and passes it.",
 "studio-quote-block":"Buy when the bid is above zero; a test can't give a quote, and blocks on it.",
 "studio-sweep":"Buy on a rising close with a stop at far times the price; sell above 100 plus n.",
 "studio-level":"Buy when the close is above level, and hold.",
 "studio-tie-no-read":"Buy at once with a stop 1% under, and sell on the close past 5% over.",
 "studio-tie-1m-read":"Buy when the 1m close is positive, with a stop 1% under, and sell on the close past 5% over.",
 "studio-two-up":"Buy on two rising closes, sell on a falling one.",
 "tie-engine":"Buy above 99.5 with a stop 1% under and a take profit 5% over, both resting.",
 "tie-engine-offtick":"Buy above 99.5 with a stop just under 1% below, off the tick, and a take profit 5% over, both resting.",
 "tie-engine-stop-only":"Buy above 99.5 with a stop 1% under, resting.",
 "snap-stop":"Buy at once, with a stop 1.234567 under the close, snapped up onto the tick by its own modifier.",
 "parity-hold":"Buy at once and hold.",
 "parity-flip":"Buy at once, sell on the next close.",
 "parity-1m-gate":"Buy when the last closed 1m bar is positive, sell on the next close.",
 "parity-news":"Buy when the news-eth score is known, sell on the next close.",
 "parity-news-now":"Buy when the live-only news-now score is known, sell on the next close; a test blocks it.",
 "parity-stop-snap":"Buy at once, with a stop 1.234567 under the close, snapped up onto the tick by its own modifier.",
 "parity-long":"Buy at once, sell on a falling close.",
 "door-sequence":"Buy above 100 on a rising close with a stop at 90% of it; sell on a close under 98.",
 "replay-sweep":"Buy above threshold plus 90, with a stop 1% under and a take profit 5% over, both resting.",
}
TICK={"fault-dex":(0.000001,1000000.0),"parity-net":(0.01,100.0),"agree-net":(0.01,100.0)}
scale_expr=re.compile(r"\[1\.0e0(?:, 1\.0e\d+)*\]\[int\(instrument_tick_places\)\]")
only=sys.argv[1:]
for f in sorted(glob.glob(src+'*.json')):
  name=os.path.basename(f)[:-5]
  if only and name not in only: continue
  d=json.load(open(f)); c=d['connections']
  d['directions']=DIRS[name]; ren={}
  for k in list(c):
    if k.startswith('val_'):
      v=c.pop(k); n=k[4:]; ren[k]=n
      c[n]={"value":{"type":"number","default":v["is"]},"set_by":"open"}
  c.pop('instrument_tick',None); c.pop('instrument_tick_places',None)
  venue=c['venue']; mods=venue.get('modifiers',{}).get('out',[])
  if mods:
    t,sc=TICK[venue['trade']]
    venue['modifiers']['out']=[scale_expr.sub('instruments.scale',m).replace('instrument_tick','instruments.tick') for m in mods]
    c['instruments']={"value":{"type":"object","properties":{"tick":{"type":"number"},"scale":{"type":"number"}},"required":["tick","scale"]},"set_by":"written","is":{"tick":t,"scale":sc}}
  s=json.dumps(d,indent=2)
  for a,b in ren.items(): s=re.sub(r'\b'+a+r'\b',b,s)
  assert 'instrument_tick' not in s and 'val_' not in s, name
  open(dst+name+'.json','w').write(s+'\n'); print(name)
