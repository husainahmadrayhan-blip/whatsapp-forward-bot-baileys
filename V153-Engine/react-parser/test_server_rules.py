from server import apply_fixed_output_rules, blank, split_name
assert split_name('Solo') == ('Solo','')
assert split_name('One Name') == ('One','Name')
for order,expected in [('1','1'),('11','11'),('12','8'),('','8')]:
 d=blank(); d['person']['childOrder']=order; apply_fixed_output_rules(d)
 assert d['person']['childOrder']==expected,(order,d['person']['childOrder'])
for year,blank_expected in [(2012,True),(2013,False)]:
 d=blank(); d['person']['birthDate']='01/01/'+str(year)
 for role in ('father','mother'):
  for field in ('brn','birthDate','nid','passport'): d[role][field]='TESTVALUE'
 apply_fixed_output_rules(d)
 for role in ('father','mother'):
  for field in ('brn','birthDate','nid','passport'):
   assert (d[role][field]=='')==blank_expected,(year,role,field,d[role][field])
print('SYNTHETIC_PASS: single-name, childOrder range/default, parent cutoff')
