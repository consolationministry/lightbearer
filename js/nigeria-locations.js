let datasetPromise;
export async function attachNigeriaLocationSuggestions(stateInput,lgaInput,note){
 if(!stateInput||!lgaInput)return;
 stateInput.setAttribute('list','pastor-state-options');
 lgaInput.setAttribute('list','pastor-lga-options');
 const statesList=document.createElement('datalist');statesList.id='pastor-state-options';
 const lgasList=document.createElement('datalist');lgasList.id='pastor-lga-options';
 stateInput.after(statesList);lgaInput.after(lgasList);
 if(note)note.textContent='Loading Nigerian states and LGAs. You can also type a location manually.';
 if(!datasetPromise)datasetPromise=fetch('https://api.openadmindata.org/api/v1/countries/ng.json',{cache:'force-cache'}).then(r=>{if(!r.ok)throw new Error('Location list unavailable');return r.json()}).then(d=>({states:d.data?.state||[],lgas:d.data?.lga||[]})).catch(()=>null);
 const data=await datasetPromise;
 if(!data){if(note)note.textContent='Location suggestions are unavailable right now. You can still type the state and LGA manually.';return}
 statesList.innerHTML=data.states.map(x=>'<option value="'+String(x.name_en).replace(/[&<>"]/g,'')+'"></option>').join('');
 const fill=()=>{const selected=data.states.find(x=>String(x.name_en).toLowerCase()===stateInput.value.trim().toLowerCase());const rows=selected?data.lgas.filter(x=>x.parent_id===selected.id):[];lgasList.innerHTML=rows.map(x=>'<option value="'+String(x.name_en).replace(/[&<>"]/g,'')+'"></option>').join('')};
 stateInput.addEventListener('input',fill);stateInput.addEventListener('change',fill);fill();
 if(note)note.textContent='Nigeria location directory loaded: '+data.states.length+' states / FCT and '+data.lgas.length+' LGAs. Suggestions are optional; manual typing is allowed. Source: Open Admin Data (CC BY 4.0).';
}
