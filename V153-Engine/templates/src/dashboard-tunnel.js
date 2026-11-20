// Public Dashboard Tunnel intentionally disabled.
// The authenticated Dashboard Gateway remains available on 127.0.0.1:8792.
function startDashboardTunnel() {
  return {
    start: async () => {
      console.log('[DASHBOARD TUNNEL] Disabled by local-only configuration.');
      return '';
    },
    stop: () => {},
    getPublicUrl: () => ''
  };
}
module.exports = { startDashboardTunnel };
