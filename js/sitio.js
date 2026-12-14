const P=[['index.html','Inicio'],['explorar.html','Explorar'],['comparar.html','Comparar'],['simulador.html','Simulador'],['motor.html','El motor'],['datos.html','Datos']];
const cur=location.pathname.split('/').pop()||'index.html';
document.body.insertAdjacentHTML('afterbegin',`<nav class="topnav"><div class="cont"><a class="brand" href="index.html">Campañas Gemelas <i>Puno</i></a><div class="links">${P.map(([h,t])=>`<a href="${h}" class="${h===cur?'on':''}">${t}</a>`).join('')}</div></div></nav>`);
document.body.insertAdjacentHTML('beforeend',`<footer class="foot"><div class="cont"><b>Campañas Gemelas Puno</b> · Consulta histórica de lluvia por distrito, región Puno.<br>Datos: lluvia satelital CHIRPS v3 · índices El Niño NOAA · límites Natural Earth · imágenes Esri y NASA GIBS.<br><b>Aviso:</b> guía histórica de apoyo; no es pronóstico oficial y no reemplaza a SENAMHI. <a href="explorar.html">Ir a la herramienta</a></div></footer>`);
const m=document.getElementById('heromap');
if(m&&window.L){const map=L.map(m,{zoomControl:false,attributionControl:false,dragging:false,scrollWheelZoom:false,doubleClickZoom:false,touchZoom:false,keyboard:false}).setView([-15.2,-70.1],7);
L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',{maxZoom:10}).addTo(map);}

document.head.insertAdjacentHTML('beforeend',`<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='88'%3E🌧️%3C/text%3E%3C/svg%3E">`);
const q=document.getElementById('qd');
if(q)fetch('distritos_puno.json').then(r=>r.json()).then(D=>{q.innerHTML='<option value="">Elige tu distrito…</option>'+D.slice().sort((a,b)=>a.n.localeCompare(b.n,'es')).map(d=>`<option value="${d.id}">${d.n} · ${d.p}</option>`).join('');
q.onchange=()=>{if(q.value)location.href='explorar.html?d='+q.value;};});
