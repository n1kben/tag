// Full-length variant of the four-client playtest. Run against a local game server.
process.argv.push('--full');
await import('./mp-e2e');
export {};
