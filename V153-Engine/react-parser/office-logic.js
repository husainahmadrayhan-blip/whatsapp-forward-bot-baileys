const ADDRESS_KEYS=['country','division','district','upazila','union','ward','wardId','wardNumber','wardLabel','area','areaId','areaLabel','divisionId','districtId','upazilaId','unionId','parentGeoId','postOfficeBn','postOfficeEn','postCode','villageBn','villageEn','houseRoadBn','houseRoadEn'];

export function normalizeOfficeRecord(office){
 const legacy=office?.address||office?.birthPlace||office?.permanentAddress||{};
 const birthPlace=office?.birthPlace||legacy;
 const permanentAddress=office?.permanentAddress||legacy;
 const presentAddress=office?.presentAddress||office?.permanentAddress||legacy;
 return {...office,address:office?.address||permanentAddress,birthPlace,permanentAddress,presentAddress};
}

export function officeAddress(office,role){
 const normalized=normalizeOfficeRecord(office);
 const source=role==='birthPlace'?normalized.birthPlace:(role==='permanentAddress'?normalized.permanentAddress:normalized.presentAddress);
 return Object.fromEntries(ADDRESS_KEYS.filter(key=>typeof source?.[key]==='string'||typeof source?.[key]==='number').map(key=>[key,String(source[key])]));
}

export function assignOffice(data,office,mode,priorBirth){
 if(!['all','permanentPresent','birthPresent'].includes(mode))throw Error('অফিস ব্যবহারের ধরন ভুল');
 const normalized=normalizeOfficeRecord(office);
 const permanentAddress=officeAddress(normalized,'permanentAddress');
 const presentAddress=officeAddress(normalized,'presentAddress');
 const birthPlace=officeAddress(normalized,'birthPlace');
 if(mode!=='birthPresent'&&!permanentAddress.district)throw Error(office.name+' ঠিকানায় জেলা নেই');
 if(!presentAddress.district)throw Error(office.name+' বর্তমান ঠিকানায় জেলা নেই');
 const result={...data};
 if(mode==='all'){
  if(!birthPlace.district)throw Error(office.name+' জন্মস্থানের ঠিকানায় জেলা নেই');
  result.birthPlace=birthPlace;result.permanentAddress=permanentAddress;result.presentAddress=presentAddress;
 }else if(mode==='birthPresent'){
  if(!birthPlace.district)throw Error(office.name+' জন্মস্থানের ঠিকানায় জেলা নেই');
  result.birthPlace=birthPlace;result.presentAddress=presentAddress;
 }else{
  result.permanentAddress=permanentAddress;result.presentAddress=presentAddress;
  if(priorBirth!==undefined)result.birthPlace=structuredClone(priorBirth);
 }
 return result;
}
