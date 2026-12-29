// Si se llega desde una tarjeta de la portada, el velo empieza tapando la pantalla para que no haya parpadeo.
try { if (!sessionStorage.getItem('netm-dive')) document.documentElement.classList.remove('is-arriving'); }
catch (error) { document.documentElement.classList.remove('is-arriving'); }
// Red de seguridad: si los scripts no cargan, el velo no se queda tapando la página.
setTimeout(function () { document.documentElement.classList.remove('is-arriving'); }, 2500);
