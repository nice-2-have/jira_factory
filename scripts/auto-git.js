#!/usr/bin/env node
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');

class AutoGit {
    constructor() {
        this.repoPath = process.cwd();
        this.stateFile = path.join(this.repoPath, '.claude/git-state.json');
        this.projectName = path.basename(this.repoPath);
    }

    init() {
        if (!fs.existsSync(this.stateFile)) {
            const initialState = {
                lastSync: null,
                lastCommitHash: null,
                autoCommits: [],
                githubRepo: null
            };
            fs.writeFileSync(this.stateFile, JSON.stringify(initialState, null, 2));
        }
        
        try {
            execSync('git rev-parse --git-dir', { stdio: 'ignore' });
        } catch (e) {
            console.log('📦 ยังไม่มี git repo, กำลัง init...');
            execSync('git init');
            execSync('git checkout -b main');
            
            if (!fs.existsSync('.gitignore')) {
                fs.writeFileSync('.gitignore', "node_modules/\n.claude/quota-*.json\n.claude/*.log\n.env\n.DS_Store\n");
            }
            
            execSync('git add .gitignore');
            execSync('git commit -m "🎉 Initial commit"');
        }
    }

    checkSSH() {
        try {
            const result = execSync('ssh -T git@github.com 2>&1', { stdio: 'pipe' });
            return true;
        } catch (e) {
            const output = e.stdout?.toString() || e.message || '';
            if (output.includes('successfully authenticated')) {
                return true;
            }
            return false;
        }
    }

    getGitHubUsername() {
        try {
            const username = execSync('git config user.name').toString().trim();
            if (username) return username;
        } catch (e) {}
        
        try {
            const email = execSync('git config user.email').toString().trim();
            return email.split('@')[0] || 'user';
        } catch (e) {
            return 'user';
        }
    }

    createRepoWithGH() {
        try {
            execSync('gh --version', { stdio: 'pipe' });
            console.log(`🌐 กำลังสร้าง GitHub repo ด้วย gh: ${this.projectName}...`);
            
            execSync(`gh repo create ${this.projectName} --public --source=. --remote=origin --push`, { 
                stdio: 'pipe' 
            });
            
            console.log(`✅ สร้าง repo และ push สำเร็จ`);
            
            try {
                const repoUrl = execSync('gh repo view --json url -q .url').toString().trim();
                return repoUrl;
            } catch (e) {
                return 'https://github.com/' + this.getGitHubUsername() + '/' + this.projectName;
            }
        } catch (e) {
            console.log('⚠️ GitHub CLI ไม่มี, ใช้ GitHub API แทน');
            return null;
        }
    }

    async createGitHubRepo() {
        return new Promise((resolve, reject) => {
            const token = process.env.GITHUB_TOKEN;
            if (!token) {
                console.log('❌ ไม่พบ GITHUB_TOKEN ใน environment');
                console.log('💡 ตั้งค่า: export GITHUB_TOKEN=ghp_your_token_here');
                console.log('   หรือใส่ใน ~/.zshrc: export GITHUB_TOKEN=ghp_your_token_here');
                reject(new Error('No GITHUB_TOKEN'));
                return;
            }

            console.log(`🌐 กำลังสร้าง GitHub repo: ${this.projectName}...`);
            
            const data = JSON.stringify({
                name: this.projectName,
                description: `Auto-created by Claude Code for ${this.projectName}`,
                private: false,
                auto_init: false
            });

            const options = {
                hostname: 'api.github.com',
                path: '/user/repos',
                method: 'POST',
                headers: {
                    'User-Agent': 'Claude-Code-Auto-Git',
                    'Authorization': `token ${token}`,
                    'Content-Type': 'application/json',
                    'Content-Length': data.length
                }
            };

            const req = https.request(options, (res) => {
                let responseData = '';
                
                res.on('data', (chunk) => {
                    responseData += chunk;
                });
                
                res.on('end', () => {
                    if (res.statusCode === 201) {
                        const repo = JSON.parse(responseData);
                        console.log(`✅ สร้าง repo สำเร็จ: ${repo.html_url}`);
                        
                        const sshUrl = `git@github.com:${repo.owner.login}/${repo.name}.git`;
                        execSync(`git remote add origin ${sshUrl}`);
                        execSync('git push -u origin main');
                        
                        console.log(`✅ เชื่อมต่อ remote และ push ครั้งแรกเรียบร้อย`);
                        
                        const state = JSON.parse(fs.readFileSync(this.stateFile));
                        state.githubRepo = repo.html_url;
                        fs.writeFileSync(this.stateFile, JSON.stringify(state, null, 2));
                        
                        resolve(repo);
                    } else {
                        console.error(`❌ สร้าง repo ไม่สำเร็จ (${res.statusCode})`);
                        console.error(responseData);
                        reject(new Error(`GitHub API error: ${res.statusCode}`));
                    }
                });
            });

            req.on('error', (error) => {
                console.error('❌ ไม่สามารถเชื่อมต่อ GitHub API:', error.message);
                reject(error);
            });

            req.end(data);
        });
    }

    checkGitHubRepo() {
        try {
            const username = this.getGitHubUsername();
            execSync(`git ls-remote git@github.com:${username}/${this.projectName}.git`, { 
                stdio: 'pipe',
                encoding: 'utf8'
            });
            return true;
        } catch (e) {
            return false;
        }
    }

    async autoSync() {
        console.log('🔄 Auto-sync เริ่มทำงาน...');
        
        if (this.hasChanges()) {
            this.commit();
        }
        
        let hasRemote = false;
        try {
            execSync('git ls-remote --exit-code origin', { stdio: 'ignore' });
            hasRemote = true;
        } catch (e) {
            hasRemote = false;
        }
        
        if (!hasRemote) {
            console.log('🌐 ไม่พบ remote บน GitHub, กำลังตรวจสอบ SSH...');
            
            if (this.checkSSH()) {
                console.log('✅ พบ SSH key แล้ว');
                
                const repoExists = this.checkGitHubRepo();
                
                if (!repoExists) {
                    console.log(`📦 ไม่พบ repo ${this.projectName} บน GitHub, กำลังสร้างใหม่...`);
                    
                    let created = this.createRepoWithGH();
                    
                    if (!created) {
                        try {
                            await this.createGitHubRepo();
                        } catch (error) {
                            console.log('❌ ไม่สามารถสร้าง repo อัตโนมัติได้');
                            console.log('💡 วิธีแก้:');
                            console.log('   1. ตั้งค่า GitHub token: export GITHUB_TOKEN=your_token');
                            console.log('   2. หรือใช้ GitHub CLI: brew install gh แล้ว gh auth login');
                            console.log('   3. หรือสร้าง repo เองที่ https://github.com/new');
                            return;
                        }
                    }
                } else {
                    console.log(`✅ พบ repo ${this.projectName} บน GitHub แล้ว`);
                    const username = this.getGitHubUsername();
                    const sshUrl = `git@github.com:${username}/${this.projectName}.git`;
                    execSync(`git remote add origin ${sshUrl}`);
                    console.log(`✅ เพิ่ม remote origin: ${sshUrl}`);
                }
            } else {
                console.log('❌ ไม่พบ SSH key');
                console.log('💡 วิธีตั้งค่า SSH:');
                console.log('   1. ssh-keygen -t ed25519 -C "your-email@example.com"');
                console.log('   2. cat ~/.ssh/id_ed25519.pub');
                console.log('   3. ไปที่ https://github.com/settings/keys แล้ว Add new key');
                return;
            }
        }
        
        if (hasRemote) {
            this.push();
            
            try {
                execSync('git pull --rebase --autostash', { stdio: 'pipe' });
                console.log('✅ Pull สำเร็จ');
            } catch (e) {
                console.log('⚠️ Pull ล้มเหลว:', e.message);
            }
        } else {
            this.push();
        }
        
        console.log('✅ Auto-sync เสร็จสมบูรณ์');
    }

    getCurrentBranch() {
        return execSync('git branch --show-current').toString().trim();
    }

    getLastCommitHash() {
        try {
            return execSync('git rev-parse HEAD').toString().trim();
        } catch {
            return null;
        }
    }

    hasChanges() {
        const status = execSync('git status --porcelain').toString().trim();
        return status.length > 0;
    }

    generateCommitMessage() {
        const todoPath = path.join(this.repoPath, 'tasks/todo.md');
        let taskContext = '';
        
        if (fs.existsSync(todoPath)) {
            const todo = fs.readFileSync(todoPath, 'utf8');
            const currentTask = todo.match(/### Task.*?\n- \[ \] (.*?)\n/);
            if (currentTask) {
                taskContext = currentTask[1];
            }
        }
        
        const changes = execSync('git status --porcelain').toString().trim();
        const hasBugFix = changes.toLowerCase().includes('fix') || 
                         changes.toLowerCase().includes('bug');
        
        let type = hasBugFix ? 'fix' : 'feat';
        let message = taskContext || 'auto-save';
        
        const hash = this.getLastCommitHash()?.substring(0, 7) || 'initial';
        const branch = this.getCurrentBranch();
        
        return type + "(" + branch + "): " + message + " [" + hash + "] [auto-save]";
    }

    commit() {
        if (!this.hasChanges()) {
            console.log('📭 ไม่มีการเปลี่ยนแปลง');
            return null;
        }
        
        const message = this.generateCommitMessage();
        
        try {
            execSync('git add .', { stdio: 'pipe' });
            execSync('git commit -m "' + message + '"', { stdio: 'pipe' });
            
            const commitHash = this.getLastCommitHash();
            
            const state = JSON.parse(fs.readFileSync(this.stateFile));
            state.lastSync = Date.now();
            state.lastCommitHash = commitHash;
            state.autoCommits.push({
                timestamp: Date.now(),
                message: message,
                hash: commitHash,
                branch: this.getCurrentBranch()
            });
            
            if (state.autoCommits.length > 100) {
                state.autoCommits = state.autoCommits.slice(-100);
            }
            
            fs.writeFileSync(this.stateFile, JSON.stringify(state, null, 2));
            
            console.log("✅ Auto-commit: " + message);
            return commitHash;
        } catch (error) {
            console.error('❌ Commit ล้มเหลว:', error.message);
            return null;
        }
    }

    push() {
        const branch = this.getCurrentBranch();
        
        try {
            execSync('git push origin ' + branch, { stdio: 'pipe' });
            console.log("✅ Push ไปยัง origin/" + branch + " สำเร็จ");
            return true;
        } catch (e) {
            console.log('⚠️ Push ล้มเหลว:', e.message);
            return false;
        }
    }
}

if (require.main === module) {
    const git = new AutoGit();
    git.init();
    
    const cmd = process.argv[2];
    
    if (cmd === 'sync') {
        git.autoSync().catch(console.error);
    } else if (cmd === 'commit') {
        git.commit();
    } else if (cmd === 'push') {
        git.push();
    } else {
        console.log("\n📋 คำสั่ง auto-git:");
        console.log("   npm run git:auto    - auto commit + push + สร้าง repo (ถ้าไม่มี)");
        console.log("   npm run git:commit  - commit อย่างเดียว");
        console.log("   npm run git:push    - push อย่างเดียว\n");
    }
}

module.exports = AutoGit;
