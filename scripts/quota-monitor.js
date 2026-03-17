#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');

class QuotaMonitor {
    constructor() {
        // 5-hour limit
        this.quotaFile = path.join(process.cwd(), '.claude/quota-state.json');
        
        // Weekly limit
        this.weeklyFile = path.join(process.cwd(), '.claude/weekly-state.json');
        this.backupFile = path.join(os.homedir(), '.claude/weekly-global-backup.json');
        
        // 5-hour config
        this.maxPrompts = 20;
        this.windowHours = 5;
        this.warningThreshold = 5;
        this.criticalThreshold = 2;
        
        // Weekly limit (Pro plan ~40-80 ชั่วโมง)
        this.weeklyHoursMax = 80;
        this.weeklyWarningThreshold = 60;
        this.weeklyCriticalThreshold = 75;
    }

    init() {
        // 5-hour quota
        if (!fs.existsSync(this.quotaFile)) {
            const initialState = {
                promptsUsed: 0,
                windowStart: Date.now(),
                history: [],
                lastReset: null,
                alerts: []
            };
            fs.writeFileSync(this.quotaFile, JSON.stringify(initialState, null, 2));
        }
        
        // Weekly quota
        if (!fs.existsSync(this.weeklyFile)) {
            const weeklyState = {
                weekStart: this.getWeekStart(),
                hoursUsed: 0,
                history: [],
                alerts: [],
                lastCheck: null
            };
            fs.writeFileSync(this.weeklyFile, JSON.stringify(weeklyState, null, 2));
        }
        
        // Backup
        if (!fs.existsSync(this.backupFile)) {
            const dir = path.dirname(this.backupFile);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            fs.copyFileSync(this.weeklyFile, this.backupFile);
        }
    }

    getWeekStart() {
        const now = new Date();
        const day = now.getDay();
        const diff = now.getDate() - day + (day === 0 ? -6 : 1);
        const monday = new Date(now.setDate(diff));
        monday.setHours(0, 0, 0, 0);
        return monday.getTime();
    }

    checkWeeklyLimit() {
        try {
            const result = execSync('echo "test" | claude --quick 2>&1', { 
                stdio: 'pipe',
                encoding: 'utf8',
                timeout: 3000,
                killSignal: 'SIGKILL'
            });
            
            return { limited: false, message: "OK" };
        } catch (e) {
            const output = e.stdout?.toString() || e.message || '';
            
            if (output.includes('hit your limit') || output.includes('weekly limit')) {
                const match = output.match(/resets? (\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
                let resetTime = 'unknown';
                if (match) {
                    const hour = match[1];
                    const minute = match[2] || '00';
                    const ampm = match[3] || '';
                    resetTime = hour + ':' + minute + ' ' + ampm;
                }
                return {
                    limited: true,
                    resetTime: resetTime,
                    message: output.trim()
                };
            }
            
            return { limited: false, message: "Unknown error, assuming OK" };
        }
    }

    trackPrompt() {
        const state = this.readState();
        const now = Date.now();
        
        if (now - state.windowStart > this.windowHours * 60 * 60 * 1000) {
            state.history.push({
                date: new Date(state.windowStart).toISOString(),
                promptsUsed: state.promptsUsed
            });
            state.promptsUsed = 0;
            state.windowStart = now;
            state.lastReset = now;
        }
        
        state.promptsUsed++;
        this.saveState(state);
        this.check5HourStatus(state);
        
        if (state.promptsUsed % 20 === 0) {
            this.trackWeeklyUsage(1);
        }
        
        return state.promptsUsed;
    }

    trackWeeklyUsage(hours = 1) {
        const state = JSON.parse(fs.readFileSync(this.weeklyFile, 'utf8'));
        const now = Date.now();
        
        if (now - state.weekStart > 7 * 24 * 60 * 60 * 1000) {
            state.history.push({
                weekStart: new Date(state.weekStart).toISOString(),
                hoursUsed: state.hoursUsed
            });
            state.weekStart = this.getWeekStart();
            state.hoursUsed = 0;
        }
        
        state.hoursUsed += hours;
        state.lastCheck = now;
        fs.writeFileSync(this.weeklyFile, JSON.stringify(state, null, 2));
        
        this.checkWeeklyStatus(state);
    }

    check5HourStatus(state) {
        const remaining = this.maxPrompts - state.promptsUsed;
        const percentUsed = (state.promptsUsed / this.maxPrompts) * 100;
        
        const alert = {
            timestamp: Date.now(),
            type: '5-hour',
            remaining: remaining,
            percentUsed: percentUsed
        };
        
        if (remaining <= this.criticalThreshold) {
            alert.level = 'CRITICAL';
            alert.message = "⚠️⚠️⚠️ 5-hour quota เหลือแค่ " + remaining + " prompts!";
            this.sendAlert(alert);
        } else if (remaining <= this.warningThreshold) {
            alert.level = 'WARNING';
            alert.message = "⚠️ 5-hour quota เหลือ " + remaining + " prompts (ใช้ไป " + percentUsed.toFixed(1) + "%)";
            this.sendAlert(alert);
        }
        
        state.alerts = state.alerts || [];
        state.alerts.push(alert);
        if (state.alerts.length > 100) state.alerts.shift();
        this.saveState(state);
    }

    checkWeeklyStatus(state) {
        const percentUsed = (state.hoursUsed / this.weeklyHoursMax) * 100;
        const remaining = this.weeklyHoursMax - state.hoursUsed;
        
        const alert = {
            timestamp: Date.now(),
            type: 'weekly',
            hoursUsed: state.hoursUsed,
            percentUsed: percentUsed
        };
        
        if (state.hoursUsed >= this.weeklyCriticalThreshold) {
            alert.level = 'CRITICAL';
            alert.message = "⚠️⚠️⚠️ Weekly limit ใกล้หมด! ใช้ไป " + state.hoursUsed.toFixed(1) + "/" + this.weeklyHoursMax + " ชม.";
            this.sendAlert(alert);
        } else if (state.hoursUsed >= this.weeklyWarningThreshold) {
            alert.level = 'WARNING';
            alert.message = "⚠️ Weekly limit: ใช้ไป " + state.hoursUsed.toFixed(1) + "/" + this.weeklyHoursMax + " ชม. (" + percentUsed.toFixed(1) + "%)";
            this.sendAlert(alert);
        }
        
        state.alerts = state.alerts || [];
        state.alerts.push(alert);
        if (state.alerts.length > 100) state.alerts.shift();
        fs.writeFileSync(this.weeklyFile, JSON.stringify(state, null, 2));
    }

    sendAlert(alert) {
        console.log("\n🔔 [" + alert.level + "][" + alert.type + "] " + alert.message);
        
        const alertFile = path.join(process.cwd(), '.claude/ALERTS.log');
        const logEntry = new Date().toISOString() + " | " + alert.level + " | " + alert.type + " | " + alert.message + "\n";
        fs.appendFileSync(alertFile, logEntry);
    }

    getTimeUntil5HourReset() {
        const state = this.readState();
        const elapsed = Date.now() - state.windowStart;
        const remaining = (this.windowHours * 60 * 60 * 1000) - elapsed;
        const hours = Math.floor(remaining / (60 * 60 * 1000));
        const minutes = Math.floor((remaining % (60 * 60 * 1000)) / (60 * 1000));
        return hours + "h " + minutes + "m";
    }

    getDaysUntilWeeklyReset() {
        const state = JSON.parse(fs.readFileSync(this.weeklyFile, 'utf8'));
        const weekEnd = state.weekStart + (7 * 24 * 60 * 60 * 1000);
        const remaining = weekEnd - Date.now();
        const days = Math.ceil(remaining / (24 * 60 * 60 * 1000));
        return days;
    }

    readState() {
        return JSON.parse(fs.readFileSync(this.quotaFile, 'utf8'));
    }

    saveState(state) {
        fs.writeFileSync(this.quotaFile, JSON.stringify(state, null, 2));
        try {
            fs.copyFileSync(this.quotaFile, path.join(os.homedir(), '.claude/quota-backup.json'));
        } catch (e) {}
    }

    getStatus() {
        const state = this.readState();
        const remaining5h = this.maxPrompts - state.promptsUsed;
        
        let weeklyState = { hoursUsed: 0, weekStart: this.getWeekStart() };
        if (fs.existsSync(this.weeklyFile)) {
            weeklyState = JSON.parse(fs.readFileSync(this.weeklyFile, 'utf8'));
        }
        
        const realtimeCheck = this.checkWeeklyLimit();
        
        const resetTime = new Date(state.windowStart + (this.windowHours * 60 * 60 * 1000));
        
        return {
            fiveHour: {
                used: state.promptsUsed,
                remaining: remaining5h,
                total: this.maxPrompts,
                percentUsed: (state.promptsUsed / this.maxPrompts) * 100,
                windowStart: new Date(state.windowStart).toLocaleString('th-TH'),
                windowEnd: resetTime.toLocaleString('th-TH'),
                timeUntilReset: this.getTimeUntil5HourReset()
            },
            weekly: {
                hoursUsed: weeklyState.hoursUsed,
                hoursTotal: this.weeklyHoursMax,
                percentUsed: (weeklyState.hoursUsed / this.weeklyHoursMax) * 100,
                weekStart: new Date(weeklyState.weekStart).toLocaleString('th-TH'),
                weekEnd: new Date(weeklyState.weekStart + 7*24*60*60*1000).toLocaleString('th-TH'),
                daysUntilReset: this.getDaysUntilWeeklyReset(),
                remainingHours: (this.weeklyHoursMax - weeklyState.hoursUsed).toFixed(1)
            },
            realtime: {
                limited: realtimeCheck.limited,
                resetTime: realtimeCheck.resetTime || null,
                message: realtimeCheck.message
            }
        };
    }

    static async preHook() {
        const monitor = new QuotaMonitor();
        monitor.init();
        
        const state = monitor.readState();
        const now = Date.now();
        
        if (now - state.windowStart > monitor.windowHours * 60 * 60 * 1000) {
            state.history.push({
                date: new Date(state.windowStart).toISOString(),
                promptsUsed: state.promptsUsed
            });
            state.promptsUsed = 0;
            state.windowStart = now;
            monitor.saveState(state);
        }
        
        if (state.promptsUsed >= monitor.maxPrompts) {
            const timeLeft = monitor.getTimeUntil5HourReset();
            throw new Error("⚠️ 5-hour quota หมด! รออีก " + timeLeft + " (reset " + new Date(state.windowStart + (monitor.windowHours*60*60*1000)).toLocaleTimeString('th-TH') + ")");
        }
        
        const weeklyCheck = monitor.checkWeeklyLimit();
        if (weeklyCheck.limited) {
            throw new Error("⚠️ Weekly limit หมด! " + (weeklyCheck.resetTime ? "reset " + weeklyCheck.resetTime : "รอ 7 วัน"));
        }
        
        monitor.trackPrompt();
    }
}

if (require.main === module) {
    const monitor = new QuotaMonitor();
    monitor.init();
    
    const cmd = process.argv[2];
    
    if (cmd === 'status') {
        const status = monitor.getStatus();
        
        console.log("\n" + "=".repeat(60));
        console.log("📊 CLAUDE CODE QUOTA STATUS (ULTIMATE)");
        console.log("=".repeat(60));
        
        console.log("\n⏱️  ระยะสั้น (5-hour limit):");
        console.log("   ใช้ไปแล้ว: " + status.fiveHour.used + " / " + status.fiveHour.total + " prompts");
        console.log("   เหลือ: " + status.fiveHour.remaining + " prompts");
        console.log("   คิดเป็น: " + status.fiveHour.percentUsed.toFixed(1) + "%");
        console.log("   รอบนี้เริ่ม: " + status.fiveHour.windowStart);
        console.log("   จะหมดเวลา: " + status.fiveHour.windowEnd);
        console.log("   จะ reset ใน: " + status.fiveHour.timeUntilReset);
        
        const barLength = 20;
        const filled5h = Math.floor((status.fiveHour.used / status.fiveHour.total) * barLength);
        const empty5h = barLength - filled5h;
        console.log("   [" + "█".repeat(filled5h) + "░".repeat(empty5h) + "] " + status.fiveHour.percentUsed.toFixed(1) + "%");
        
        console.log("\n📅 ระยะยาว (Weekly limit):");
        console.log("   ใช้ไปแล้ว: " + status.weekly.hoursUsed.toFixed(1) + " / " + status.weekly.hoursTotal + " ชั่วโมง");
        console.log("   เหลือ: " + status.weekly.remainingHours + " ชั่วโมง");
        console.log("   คิดเป็น: " + status.weekly.percentUsed.toFixed(1) + "%");
        console.log("   สัปดาห์เริ่ม: " + status.weekly.weekStart);
        console.log("   สัปดาห์หมด: " + status.weekly.weekEnd);
        console.log("   จะ reset ใน: " + status.weekly.daysUntilReset + " วัน");
        
        const filledWeekly = Math.floor((status.weekly.hoursUsed / status.weekly.hoursTotal) * barLength);
        const emptyWeekly = barLength - filledWeekly;
        console.log("   [" + "█".repeat(filledWeekly) + "░".repeat(emptyWeekly) + "] " + status.weekly.percentUsed.toFixed(1) + "%");
        
        console.log("\n🔄 Real-time check:");
        if (status.realtime.limited) {
            console.log("   🔴 สถานะ: ใช้ไม่ได้ (weekly limit หมด)");
            console.log("   ⏰ จะ reset: " + status.realtime.resetTime);
        } else {
            console.log("   🟢 สถานะ: ใช้ได้ (ผ่านทั้งสอง limit)");
        }
        
        console.log("\n" + "=".repeat(60) + "\n");
        
    } else if (cmd === 'track') {
        monitor.trackPrompt();
        console.log('✅ บันทึกการใช้ 5-hour quota แล้ว');
        
    } else if (cmd === 'check') {
        const check = monitor.checkWeeklyLimit();
        if (check.limited) {
            console.log('🔴 Weekly limit หมด: ' + check.message);
        } else {
            console.log('🟢 Weekly limit ยังเหลือ');
        }
        
    } else {
        console.log("\n📋 คำสั่ง quota-monitor.js:");
        console.log("   status    - ดูสถานะ quota ทั้ง 5-hour และ weekly");
        console.log("   track     - บันทึกการใช้ 5-hour (1 prompt)");
        console.log("   check     - ตรวจสอบ weekly limit แบบ real-time\n");
    }
}

module.exports = QuotaMonitor;
