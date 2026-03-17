#!/usr/bin/env node
const AutoGit = require('../auto-git.js');

async function main() {
    console.log('🔄 Post-Claude: auto-save...');
    
    const git = new AutoGit();
    git.init();
    git.commit();
    
    console.log('✅ Post-Claude complete');
}

main();
