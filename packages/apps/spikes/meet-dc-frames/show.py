import json,sys
d=json.load(open(sys.argv[1]))
print(d['config']); print(d['battery'][0]['raw'],'->',d['battery'][-1]['raw'])
cols=['who','role','parent','cpuMsPerS','outKbps','decodeMsPerS','forwardMsPerS','fps','freezes','freezeMs','maxGapMs','broken','recoveriesMs','keyAsksUp','skipped','target','audioEst','videoP50','videoP95','audioP50','keys','tl']
for w in d['windows']:
  if len(sys.argv)>2 and w['label'] not in sys.argv[2:]: continue
  print('==',w['label'],'load',[round(x,1) for x in w['load']])
  print('\t'.join(cols))
  for r in w['rows']: print('\t'.join(str(r.get(c)) for c in cols))
  print('direct',w['direct']); print('relayed',w['relayed'])
