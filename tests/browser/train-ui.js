const frame = document.getElementById('frame');
const status = document.getElementById('status');
const output = document.getElementById('result');
const pause = () => new Promise(resolve => setTimeout(resolve, 80));
const waitFor = async predicate => { for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error('Chargement expiré'); };
let logs = [];
const assert = (value, text) => { logs.push(`${value ? '✓' : '✗'} ${text}`);output.textContent = logs.join('\n'); if (!value) throw new Error(text); };
const source = await (await fetch('../../index.html')).text();
const base = new URL('../../', location.href).href;
const injected = `<base href="${base}"><script>
const preferences = new Map(); Object.defineProperty(window, 'localStorage', {value: {getItem:key=>preferences.get(key)??null,setItem:(key,value)=>preferences.set(key,String(value))}});
window.__now = new Date(2026,10,15,9,58).getTime(); Date.now=()=>window.__now;
window.__requests=0;window.__starts=0;window.__stops=0;window.__wifiCalls=0;window.__wifiMode='ok';
const nativeFetch=window.fetch.bind(window);
window.fetch=(input,options)=>{
 if(!String(input).startsWith('https://wifi.sncf/'))return nativeFetch(input,options);
 window.__wifiCalls++;if(window.__wifiMode==='fail')return Promise.reject(new Error('Test hors réseau'));
 const fix=window.__ahead();
 return Promise.resolve({ok:true,status:200,text:async()=>JSON.stringify({success:true,latitude:fix.lat,longitude:fix.lon,speed:80})});
};
navigator.geolocation.getCurrentPosition=(success,error)=>{window.__requests++;window.__pending={success,error}};
window.Worker=undefined;window.setInterval=callback=>{window.__starts++;window.__tick=callback;return window.__starts};window.clearInterval=()=>window.__stops++;
// Position du train simulé, qui roule à la vitesse annoncée (80 m/s) : servie
// immobile, elle serait rejetée comme figée.
window.__at=km=>{const plan=window.__modules.STATE.tripPlan;let i=0;while(i<plan.route.length-2&&plan.cumKm[i+1]<=km)i++;const a=plan.route[i],b=plan.route[i+1],t=(km-plan.cumKm[i])/(plan.cumKm[i+1]-plan.cumKm[i]);return{lat:a.lat+(b.lat-a.lat)*t,lon:a.lon+(b.lon-a.lon)*t};};
window.__ahead=()=>{const last=window.__modules.STATE.trackingSnapshot;return window.__at(last.routeKm+.08*(window.__now-last.ts)/1000);};
window.addEventListener('error',event=>parent.postMessage({testError:event.message},location.origin));
</script><script type="module">
import {STATE} from '${base}js/state.js';import * as ui from '${base}js/ui.js';import * as session from '${base}js/tracking-session.js';import * as fixtures from '${base}tests/fixtures.js';import * as config from '${base}js/train-config.js';window.__modules={STATE,ui,session,fixtures,config};
</script>`;
frame.srcdoc = source.replace('<head>', `<head>${injected}`).replace("if ('serviceWorker' in navigator", "if (false && 'serviceWorker' in navigator");
await waitFor(() => frame.contentWindow.__modules?.STATE.trajets.length);
const win = frame.contentWindow, doc = frame.contentDocument;
const {STATE, ui, session, fixtures, config} = win.__modules;
const $ = id => doc.getElementById(id);
const change = (id, value) => { $(id).value = value;$(id).dispatchEvent(new win.Event('input', {bubbles:true}));$(id).dispatchEvent(new win.Event('change', {bubbles:true})); };
const sizes = [[320,568],[568,320],[375,667],[667,375],[393,852],[852,393],[440,956],[956,440],[834,1194],[1194,834],[1440,900]];
const resize = async (w,h) => {
    frame.width=w;frame.height=h;
    await pause();ui.renderTrainTracking({relayout:true,nowTs:win.__now});await pause();
};
const visible = node => {const r=node.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=0&&r.right<=win.innerWidth+1&&r.top>=0&&r.bottom<=win.innerHeight+1;};
const render = () => {ui.renderNavigation();ui.renderTrainTracking({relayout:true,nowTs:win.__now});};
const seed = () => {
    const fixes = fixtures.fixesAlongRoute(STATE.currentRoute,STATE.departureTimestamp,{toSeconds:3600,stepSeconds:5,lateSeconds:120});
    for(const fix of fixes) session.ingestFix(STATE,fix.position,fix.ts,{locationMethod:'geo'});
    win.__now=fixes.at(-1).ts;render();
};
async function run() {
    logs=[];
    try {
        assert(STATE.view==='home'&&!STATE.session.active,'Première ouverture sur l’accueil');
        assert($('start-btn').disabled,'Lancement désactivé sans trajet');
        doc.querySelector('input[name="route-group"][value="PARIS_TO_MARSEILLE"]').click();
        assert($('start-btn').disabled,'Horaire manquant : lancement désactivé');
        change('departure-time','23:58');
        assert($('service-rest').textContent.includes('J+1'),'Passage de minuit indiqué');
        change('departure-time','09:58');
        const before = $('service-meta').textContent;
        doc.querySelector('[data-stop-action="add"]').click();
        assert($('service-meta').textContent!==before,'Ajout d’arrêt : recalcul immédiat');
        doc.querySelector('[data-stop-action="remove"]').click();
        for(let i=0;i<35;i++)$('delta-plus').click();
        assert(STATE.draftConfig.globalDeltaSeconds===1800&&$('delta-plus').disabled,'ΔT : appuis répétés et borne haute');
        change('global-delta','0');
        const hold=$('delta-plus');const held=STATE.draftConfig.globalDeltaSeconds;
        hold.dispatchEvent(new win.PointerEvent('pointerdown',{bubbles:true,button:0}));hold.dispatchEvent(new win.PointerEvent('pointerup',{bubbles:true}));hold.dispatchEvent(new win.MouseEvent('click',{bubbles:true,detail:1}));
        assert(STATE.draftConfig.globalDeltaSeconds===held+60,'ΔT : un appui au pointeur vaut une seule minute');
        change('global-delta','0');
        const textLeft=node=>{const range=doc.createRange();range.selectNodeContents(node);return range.getBoundingClientRect().left;};
        for(const [w,h] of sizes){
            await resize(w,h);assert(doc.documentElement.scrollWidth<=w+1,`Accueil sans débordement ${w}×${h}`);assert(visible($('start-btn')),`Action principale accessible ${w}×${h}`);
            const pill=$('departure-time').parentNode.getBoundingClientRect(),field=$('departure-time').getBoundingClientRect();
            assert(pill.width>=44&&pill.height>=44&&field.left===pill.left&&field.width===pill.width&&field.height===pill.height,`Heure de départ : champ natif sur toute la pastille, 44 px minimum ${w}×${h}`);
            const times=[...$('service-rest').querySelectorAll('time')];
            assert(times.every(time=>Math.abs(textLeft(time.firstChild)-textLeft($('departure-display')))<.5)&&win.getComputedStyle(times[0]).fontSize===win.getComputedStyle($('departure-display')).fontSize,`Colonne des horaires alignée du départ à l’arrivée ${w}×${h}`);
        }
        let pickers=0;$('departure-time').showPicker=()=>{pickers++;};
        $('departure-time').dispatchEvent(new win.PointerEvent('pointerdown',{bubbles:true,pointerType:'mouse'}));$('departure-time').dispatchEvent(new win.MouseEvent('click',{bubbles:true}));
        $('departure-time').dispatchEvent(new win.KeyboardEvent('keydown',{bubbles:true,key:'Enter'}));
        $('departure-time').dispatchEvent(new win.PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}));$('departure-time').dispatchEvent(new win.MouseEvent('click',{bubbles:true}));
        assert(pickers===2,'Heure de départ : sélecteur demandé à la souris et au clavier, natif au toucher');
        delete $('departure-time').showPicker;
        $('start-btn').click();
        assert(STATE.view==='tracking'&&STATE.session.active,'Lancer ouvre le cockpit');
        assert(win.__starts===1&&win.__requests===1,'Une boucle, une acquisition');
        win.__tick();win.__tick();assert(win.__requests===1,'Aucune accumulation de requêtes en attente');
        const pending = win.__pending;
        pending.success({coords:{latitude:STATE.currentRoute[0].lat,longitude:STATE.currentRoute[0].lon,accuracy:10},timestamp:win.__now});
        seed();
        const raw=STATE.session.samples;const passages=JSON.stringify(STATE.passageTimes);const sessionRef=STATE.session;
        const node=$('train-points').children[0];
        for(const [w,h] of sizes){
            await resize(w,h);
            assert(doc.documentElement.scrollWidth<=w+1,`Cockpit sans débordement ${w}×${h}`);
            for(const id of ['settings-btn','train-carousel','speed-gauge','arrival-time','details-btn']) assert(visible($(id)),`${id} visible ${w}×${h}`);
            const large=(h>=w&&w>=700)||(w>=1000&&h>=560);
            assert(large?visible($('speed-profile')):!$('speed-profile').getBoundingClientRect().height,`Profil ${large?'affiché':'masqué'} ${w}×${h}`);
            assert($('train-points').children[0]===node,`Carousel conservé après rotation ${w}×${h}`);
            const next=doc.querySelector('.train-point.next');const a=next.getBoundingClientRect(),b=$('train-carousel').getBoundingClientRect();
            assert(a.top+a.height/2>b.top&&a.top+a.height/2<b.bottom,`Prochain point centré ${w}×${h}`);
        }
        $('settings-btn').click();
        win.__tick();
        assert(win.__starts===1&&STATE.session===sessionRef,'Réglages : aucune recréation de session ou boucle');
        assert($('mode-switch').getAttribute('href')==='car.html'&&visible($('mode-switch')),'Réglages : accès au mode voiture');
        $('mode-switch').click();
        assert($('mode-switch-dialog').open&&STATE.session===sessionRef&&win.__stops===0,'Changement de mode en session : confirmation, suivi maintenu');
        $('mode-switch-dialog').querySelector('[data-close-dialog]').click();
        const nextPending=win.__pending;const sampleCount=raw.length;
        nextPending.success({coords:{latitude:win.__ahead().lat,longitude:win.__ahead().lon,accuracy:10},timestamp:win.__now});
        assert(raw.length===sampleCount+1,'Acquisition conservée pendant les réglages');
        $('start-btn').click();
        assert(STATE.session.samples===raw&&JSON.stringify(STATE.passageTimes)===passages,'Reprise : acquisitions et observations conservées');
        $('settings-btn').click();$('delta-plus').click();
        assert($('start-btn').dataset.mode==='apply'&&STATE.globalDeltaSeconds===0,'Modification provisoire indépendante du trajet suivi');
        $('secondary-btn').click();assert(STATE.draftConfig.globalDeltaSeconds===0,'Annulation reprend la configuration appliquée');
        $('delta-plus').click();const acquired=raw.length;const times=JSON.stringify(STATE.passageTimes);$('start-btn').click();
        assert(STATE.globalDeltaSeconds===60&&STATE.session.samples===raw&&raw.length===acquired,'Application explicite conserve l’historique brut');
        assert(JSON.stringify(STATE.passageTimes)===times,'Application horaire conserve les instants observés');
        $('details-btn').click();assert($('trip-details').open&&$('passage-log').rows.length>1,'Détail du profil et journal observé');
        const sampleRef=STATE.session.samples,sampleTotal=sampleRef.length;
        $('trip-details').querySelector('[data-profile-range="recent"]').click();
        assert($('details-profile').getAttribute('aria-label').includes('dernières minutes')&&doc.querySelectorAll('[data-profile-range="recent"][aria-pressed="true"]').length===2,'Profil : vue 15 min sur axe temporel');
        $('details-profile').dispatchEvent(new win.KeyboardEvent('keydown',{bubbles:true,key:'End'}));
        assert($('details-readout').textContent.includes('km/h mesurés'),'Profil 15 min : lecture d’une mesure au clavier');
        $('trip-details').querySelector('[data-profile-range="trip"]').click();
        assert($('details-profile').getAttribute('aria-label').includes('kilomètres')&&STATE.session.samples===sampleRef&&sampleRef.length===sampleTotal,'Profil : retour au voyage entier, historique intact');
        $('trip-details').querySelector('[data-close-dialog]').click();
        $('train-carousel').dispatchEvent(new win.Event('wheel'));assert(!$('recenter-btn').hidden,'Défilement libre avec recentrage explicite');
        $('recenter-btn').click();assert($('recenter-btn').hidden,'Recentrage du carousel');
        $('settings-btn').click();
        doc.querySelector('input[name="location-method"][value="sncf"]').click();
        assert(STATE.locationMethod==='geo','Source provisoire : acquisition GPS inchangée');
        $('start-btn').click();const sourceSamples=raw.length;win.__tick();await pause();
        assert(STATE.locationMethod==='sncf'&&raw.length===sourceSamples+1&&win.__wifiCalls===1,'WiFi SNCF : position et vitesse reçues');
        win.__wifiMode='fail';win.__tick();await pause();
        assert(STATE.locationMethod==='geo'&&STATE.session===sessionRef,'WiFi indisponible : repli GPS sans nouvelle session');
        win.__wifiMode='ok';win.__tick();await pause();win.__pending.error({code:3,message:'test'});await pause();
        assert(STATE.locationMethod==='geo'&&win.__wifiCalls===2&&$('location-status').textContent.startsWith('GPS (repli WiFi SNCF)'),'Repli GPS affiché, pas de tentative avant l’intervalle');
        let samples=raw.length;win.__now+=config.SNCF_RETRY_MS;win.__tick();await pause();
        assert(STATE.locationMethod==='sncf'&&win.__wifiCalls===3&&raw.length===samples+1&&$('info').textContent.includes('rétabli'),'Retour automatique au WiFi SNCF');
        const nativeCalls=[];let nativeReply=null;
        Object.defineProperty(win,'webkit',{configurable:true,value:{messageHandlers:{tallonNative:{postMessage:async message=>{nativeCalls.push(message);return nativeReply(message);}}}}});
        const routerFix=ts=>({ok:true,status:200,body:JSON.stringify({success:true,latitude:win.__ahead().lat,longitude:win.__ahead().lon,speed:80,timestamp:ts})});
        nativeReply=()=>routerFix(1000);samples=raw.length;win.__now+=1000;win.__tick();await pause();
        assert(nativeCalls.length===1&&nativeCalls[0].op==='sncf'&&nativeCalls[0].timeoutMs===config.SNCF_TIMEOUT_MS&&win.__wifiCalls===3&&raw.length===samples+1,'Bridge natif : requête hors fetch, position ingérée');
        win.__now+=1000;win.__tick();await pause();
        assert(STATE.locationMethod==='sncf'&&raw.length===samples+1,'Horodatage routeur inchangé : aucun doublon ingéré');
        win.__now+=config.SNCF_STALE_MS;win.__tick();await pause();
        assert(STATE.locationMethod==='geo'&&$('info').textContent.includes('figée'),'Position figée : repli GPS diagnostiqué');
        win.__tick();await pause();win.__pending.error({code:3,message:'test'});await pause();
        nativeReply=()=>({ok:true,status:200,body:'<html>CGU</html>'});win.__now+=config.SNCF_RETRY_MS;win.__tick();await pause();
        assert(STATE.locationMethod==='geo'&&$('info').textContent.includes('portail captif'),'Portail captif : GPS conservé, cause affichée');
        win.__pending.error({code:3,message:'test'});await pause();
        let releaseProbe;nativeReply=()=>new Promise(resolve=>{releaseProbe=resolve;});
        const gpsRequests=win.__requests;win.__now+=config.SNCF_RETRY_MS;win.__tick();await pause();
        assert(STATE.locationMethod==='geo'&&win.__requests===gpsRequests+1,'Tentative de retour sans réponse : le GPS reste interrogé');
        nativeReply=()=>({ok:false,kind:'timeout'});releaseProbe(nativeReply());await pause();win.__pending.error({code:3,message:'test'});await pause();
        nativeReply=message=>message.url.startsWith('https:')?{ok:false,kind:'tls',detail:'NSURLErrorDomain -1200'}:routerFix(2000);
        win.__tick();await pause();win.__pending.error({code:3,message:'test'});await pause();
        win.__now+=config.SNCF_RETRY_MS;win.__tick();await pause();
        assert(STATE.locationMethod==='sncf'&&nativeCalls.at(-2).url.startsWith('https:')&&nativeCalls.at(-1).url.startsWith('http:'),'Bridge natif : repli HTTP après échec HTTPS');
        delete win.webkit;
        const bridgeSamples=raw.length;
        win.dispatchEvent(new win.MessageEvent('message',{data:{type:'SNCF_GPS_BRIDGE',coords:{latitude:win.__ahead().lat,longitude:win.__ahead().lon,accuracy:15,speed:288},timestamp:win.__now}}));
        assert(STATE.locationMethod==='sncf'&&win.IS_SCRIPTABLE_BRIDGE&&raw.length===bridgeSamples+1,'Bridge Scriptable : acquisition et source adoptées');
        const calls=win.__wifiCalls;win.__tick();await pause();
        assert(win.__wifiCalls===calls&&win.__starts===1,'Bridge : aucun polling réseau ni double intervalle');
        $('settings-btn').click();$('secondary-btn').click();
        assert($('end-session').open&&STATE.session.active&&win.__stops===0,'Clôture : confirmation préalable, acquisition maintenue');
        $('end-session').querySelector('[data-close-dialog]').click();assert(STATE.session.active,'Annuler la clôture conserve le suivi');
        $('secondary-btn').click();$('confirm-end-btn').click();
        assert(!STATE.session.active&&STATE.session.samples.length===0&&win.__stops===1,'Clôture confirmée : une boucle arrêtée, historique effacé');
        // Prépare un état relisible pour l’inspection visuelle, sans GPS réel.
        $('start-btn').click();seed();
        const newCount=STATE.session.samples.length;
        pending.success({coords:{latitude:STATE.currentRoute[0].lat,longitude:STATE.currentRoute[0].lon,accuracy:10},timestamp:win.__now});
        assert(STATE.session.samples.length===newCount,'Réponse GPS tardive ignorée après une nouvelle session');
        // Tunnel déclaré : la progression continue, signalée comme estimée.
        const tunnel=STATE.tripPlan.tunnels.find(item=>item.startKm>STATE.trackingSnapshot.routeKm);
        let tunnelTs=win.__now+7200000;
        for(let km=tunnel.startKm-3;km<tunnel.startKm+.05;km+=.07,tunnelTs+=1000){
            const at=win.__at(km);
            session.ingestFix(STATE,{coords:{latitude:at.lat,longitude:at.lon,accuracy:10}},tunnelTs,{locationMethod:'geo'});
        }
        win.__now=tunnelTs;render();
        const entryKm=$('km-done').textContent,entryCount=STATE.session.samples.length,cursor=$('train-points').style.getPropertyValue('--cursor-top');
        assert(!$('tracking-view').hasAttribute('data-estimated')&&!$('speed-value').querySelector('img'),'Entrée de tunnel : vitesse encore mesurée');
        win.__now=tunnelTs+12000;render();
        const image=$('speed-value').querySelector('img');
        assert(image&&$('speed-unit').textContent==='ESTIMÉ'&&$('location-status').textContent.includes(tunnel.name),'Tunnel : image, mention estimée et nom de l’ouvrage');
        assert($('km-done').textContent!==entryKm&&$('train-points').style.getPropertyValue('--cursor-top')!==cursor&&STATE.session.samples.length===entryCount,'Tunnel : progression poursuivie sans mesure inventée');
        assert(!$('gauge-value').hasAttribute('data-measured')&&!$('gauge-value').hasAttribute('data-glide'),'Tunnel : arc de vitesse retiré sans glisser vers zéro');
        win.__now+=1000;render();assert($('speed-value').querySelector('img')===image,'Tunnel : image conservée entre deux rendus');
        for(const [w,h] of sizes){await resize(w,h);assert(doc.documentElement.scrollWidth<=w+1&&visible($('speed-value')),`Tunnel sans débordement ${w}×${h}`);}
        await resize(393,852);
        document.getElementById('size').value='393,852';
        status.textContent=`${logs.length} vérifications réussies · prêt pour la revue visuelle`;
        fetch(`./train-ui.html?result=success&checks=${logs.length}`);
    }catch(error){status.textContent=`ÉCHEC : ${error.message}`;console.error(error);fetch(`./train-ui.html?result=failure&message=${encodeURIComponent(error.message)}`);}
}
document.getElementById('run').onclick=()=>location.reload();
document.getElementById('size').onchange=event=>resize(...event.target.value.split(',').map(Number));
document.getElementById('home').onclick=()=>$('settings-btn').click();
document.getElementById('track').onclick=()=>$('start-btn').click();
window.addEventListener('message',event=>{if(event.data.testError){logs.push(`ERREUR JS : ${event.data.testError}`);output.textContent=logs.join('\n');}});
await run();
