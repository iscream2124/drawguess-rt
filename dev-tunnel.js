import localtunnel from 'localtunnel';

const port = process.env.PORT || 3000;
const subdomain = `drawguessrt-${Math.random().toString(16).slice(2,6)}`;

(async () => {
  const tunnel = await localtunnel({ port, subdomain });
  console.log(tunnel.url);
  ['SIGINT','SIGTERM','SIGHUP','SIGQUIT'].forEach(sig=>
    process.on(sig, ()=> tunnel.close().then(()=>process.exit(0)))
  );
})();


