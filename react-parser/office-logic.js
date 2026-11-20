const ADDRESS_KEYS=['country','division','district','upazila','union','ward','area','postOfficeBn','postOfficeEn','postCode','villageBn','villageEn','houseRoadBn','houseRoadEn'];

// Backward compatible office schema: old records use `address`; new records
// keep all three address roles independently.
export function officeAddress(office,role){
 const legacy=office?.address||{};
 const source=role==='birthPlace'
  ?(office?.birthPlace||office?.permanentAddress||legacy)
  :role==='presentAddress'
   ?(office?.presentAddress||office?.permanentAddress||legacy)
   :(office?.permanentAddress||legacy);
 return Object.fromEntries(ADDRESS_KEYS.filter(key=>typeof source?.[key]==='string'||typeof source?.[key]==='number').map(key=>[key,String(source[key])]));
}

export function normalizeOfficeRecord(office){
 const legacy=office?.address||{};
 const birthPlace=officeAddress(office,'birthPlace');
 const permanentAddress=officeAddress(office,'permanentAddress');
 const presentAddress=officeAddress(office,'presentAddress');
 return {...office,address:permanentAddress,birthPlace,permanentAddress,presentAddress};
}

export function assignOffice(data,office,mode,priorBirth){
 if(mode!=='all'&&mode!=='permanentPresent')throw Error('অফিস ব্যবহারের ধরন ভুল');
 const permanentAddress=officeAddress(office,'permanentAddress');
 const presentAddress=officeAddress(office,'presentAddress');
 if(!permanentAddress.district||!presentAddress.district)throw Error(office.name+' স্থায়ী/বর্তমান ঠিকানায় জেলা নেই');
 const result={...data,permanentAddress,presentAddress};
 if(mode==='all'){
  const birthPlace=officeAddress(office,'birthPlace');
  if(!birthPlace.district)throw Error(office.name+' জন্মস্থানের ঠিকানায় জেলা নেই');
  result.birthPlace=birthPlace;
 }else if(priorBirth!==undefined)result.birthPlace=structuredClone(priorBirth);
 return result;
}
