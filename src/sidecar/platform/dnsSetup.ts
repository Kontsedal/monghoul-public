import dns from 'node:dns';

// Bun's dns module fails with some router/ISP DNS servers for SRV lookups.
// Set public DNS servers so mongodb+srv:// connections work reliably.
// This must be called in both the main process and worker threads.
dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
