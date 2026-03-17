#!/usr/bin/env node
const QuotaMonitor = require('../quota-monitor.js');

async function main() {
    try {
        await QuotaMonitor.preHook();
        console.log('✅ Quota OK, ใช้งานได้');
    } catch (error) {
        console.error('❌', error.message);
        process.exit(1);
    }
}

main();
