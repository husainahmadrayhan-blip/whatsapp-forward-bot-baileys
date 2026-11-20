process.env.ADMIN_PORT='18787';
process.env.ADMIN_HOST='127.0.0.1';
const config=require('./config');
const {startAdminServer}=require('./admin_server');
startAdminServer(config,{});
setTimeout(()=>process.exit(0),5000);
