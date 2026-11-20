const ADDRESS_KEYS=['country','division','district','upazila','union','ward','wardId','wardNumber','wardLabel','area','areaId','areaLabel','divisionId','districtId','upazilaId','unionId','parentGeoId','postOfficeBn','postOfficeEn','postCode','villageBn','villageEn','houseRoadBn','houseRoadEn'];

export function officeAddress(office,role){
 const source=role==='presentAddress'?(office.presentAddress||office.address):office.address;
 return Object.fromEntries(ADDRESS_KEYS.filter(key=>typeof source?.[key]==='string'||typeof source?.[key]==='number').map(key=>[key,String(source[key])]));
}

export function assignOffice(data,office,mode,priorBirth){
 if(!['all','permanentPresent','birthPresent'].includes(mode))throw Error('অফিস ব্যবহারের ধরন ভুল');
 const permanentAddress=officeAddress(office,'permanentAddress');
 const presentAddress=officeAddress(office,'presentAddress');
 const birthPlace=officeAddress(office,'birthPlace');
 if(mode!=='birthPresent'&&!permanentAddress.district)throw Error(office.name+' ঠিকানায় জেলা নেই');
 if(!presentAddress.district)throw Error(office.name+' বর্তমান ঠিকানায় জেলা নেই');
 const result={...data};
 if(mode==='all'){
  if(!birthPlace.district)throw Error(office.name+' জন্মস্থানের ঠিকানায় জেলা নেই');
  result.birthPlace=birthPlace;result.permanentAddress=permanentAddress;result.presentAddress=presentAddress;
 }else if(mode==='birthPresent'){
  if(!birthPlace.district)throw Error(office.name+' জন্মস্থানের ঠিকানায় জেলা নেই');
  // /2 selects the React 'জন্ম + বর্তমান অফিস' option. The separately
  // selected address candidate remains in permanentAddress (checkbox semantics).
  result.birthPlace=birthPlace;result.presentAddress=presentAddress;
 }else{
  result.permanentAddress=permanentAddress;result.presentAddress=presentAddress;
  if(priorBirth!==undefined)result.birthPlace=structuredClone(priorBirth);
 }
 return result;
}
