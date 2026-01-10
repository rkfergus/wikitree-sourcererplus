class PopupController {
  constructor() {
    this.session = null;
    this.members = []; // Local copy to prevent loss on switching tabs
    this.failedMembers = [];
    this.init();
  }

  async init() {
    // Load session from storage first (more reliable than background)
    await this.loadFromStorage();
    
    // Also try to get from background
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getSessionState' });
      if (response?.session && !this.session) {
        this.session = response.session;
        this.members = JSON.parse(JSON.stringify(response.session.members || []));
      }
    } catch (err) {
      console.log('Could not load from background:', err);
    }
    
    this.updateUI();
    this.bindEvents();
  }

  async loadFromStorage() {
    try {
      const result = await chrome.storage.local.get(['bulkSourcerSession', 'bulkSourcerMembers']);
      if (result.bulkSourcerSession) {
        this.session = result.bulkSourcerSession;
      }
      if (result.bulkSourcerMembers) {
        this.members = result.bulkSourcerMembers;
      }
    } catch (err) {
      console.log('Could not load from storage:', err);
    }
  }

  async saveToStorage() {
    try {
      await chrome.storage.local.set({
        bulkSourcerSession: this.session,
        bulkSourcerMembers: this.members
      });
    } catch (err) {
      console.log('Could not save to storage:', err);
    }
  }

  async syncToBackground() {
    if (this.session) {
      this.session.members = this.members;
      await chrome.runtime.sendMessage({ 
        action: 'updateSession', 
        session: this.session 
      });
    }
  }

  bindEvents() {
    document.getElementById('extractBtn').addEventListener('click', () => this.extractHousehold());
    document.getElementById('recalculateBtn').addEventListener('click', () => this.recalculateMatches());
    document.getElementById('lockAllBtn').addEventListener('click', () => this.lockAll());
    document.getElementById('applyBtn').addEventListener('click', () => this.applyAllCitations());
    document.getElementById('resetBtn').addEventListener('click', () => this.reset());
    
    document.getElementById('changeNote').addEventListener('input', (e) => {
      if (this.session) {
        this.session.changeNote = e.target.value;
        this.saveToStorage();
      }
    });
  }

  async reset() {
    if (!confirm('This will clear all data. Continue?')) return;
    
    this.session = null;
    this.members = [];
    this.failedMembers = [];
    
    await chrome.storage.local.remove(['bulkSourcerSession', 'bulkSourcerMembers']);
    await chrome.runtime.sendMessage({ action: 'clearSession' });
    
    this.updateUI();
    
    document.getElementById('step1Number').classList.remove('complete');
    document.getElementById('step1Status').textContent = '';
    document.getElementById('extractionResult').innerHTML = '';
    document.getElementById('resultsSection').innerHTML = '';
    document.getElementById('progressSection').style.display = 'none';
  }

  async extractHousehold() {
    const btn = document.getElementById('extractBtn');
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Extracting...';
    document.getElementById('extractionResult').innerHTML = '';

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      
      if (!tab.url.includes('familysearch.org') && 
          !tab.url.includes('ancestry.com') && 
          !tab.url.includes('ancestry.co.uk')) {
        throw new Error('Navigate to a FamilySearch or Ancestry record first.');
      }
      
      const data = await chrome.runtime.sendMessage({ action: 'extractHousehold' });
      
      if (!data) {
        throw new Error('Failed to extract data from page.');
      }
      
      if (data.error) {
        throw new Error(data.error);
      }
      
      if (!data.householdMembers || data.householdMembers.length === 0) {
        throw new Error('No household members found.');
      }

      if (!data.citation) {
        data.citation = this.buildBasicCitation(data, tab.url);
      }

      const response = await chrome.runtime.sendMessage({
        action: 'startBulkSession',
        data: {
          ...data,
          sourceUrl: tab.url
        }
      });

      if (response.error) {
        throw new Error(response.error);
      }

      this.session = response.session;
      this.members = JSON.parse(JSON.stringify(response.session.members));
      await this.saveToStorage();
      
      this.updateUI();
      
      const baseInfo = this.session.baseProfile 
        ? ` • Using family from ${this.session.baseProfile}` 
        : '';
      
      document.getElementById('extractionResult').innerHTML = `
        <div class="success-box">
          Extracted ${data.householdMembers.length} members${baseInfo}
        </div>
      `;
      
      document.getElementById('step1Number').classList.add('complete');
      document.getElementById('step1Status').textContent = '✓';
      
    } catch (err) {
      console.error('Extraction error:', err);
      document.getElementById('extractionResult').innerHTML = `
        <div class="error-box">${err.message}</div>
      `;
    } finally {
      btn.disabled = false;
      btn.textContent = originalText;
    }
  }

  buildBasicCitation(data, url) {
    const source = url.includes('familysearch') ? 'FamilySearch' : 'Ancestry';
    const title = data.recordTitle || `${data.censusYear || ''} ${data.sourceType || 'Record'}`.trim();
    return `* '''${title}''': ${source}, [${url} ${title}]. Accessed ${new Date().toLocaleDateString()}.`;
  }

  updateUI() {
    if (!this.session) {
      document.getElementById('memberList').innerHTML = `
        <div style="padding: 16px; text-align: center; color: #888; font-size: 11px;">
          Extract household first
        </div>
      `;
      document.getElementById('matchInfo').style.display = 'none';
      return;
    }

    document.getElementById('changeNote').value = this.session.changeNote || '';
    
    // Show match info
    const lockedWithIds = this.members.filter(m => m.locked && m.wikitreeId);
    if (this.session.baseProfile || lockedWithIds.length > 0) {
      document.getElementById('matchInfo').style.display = 'block';
      const profiles = lockedWithIds.map(m => m.wikitreeId).join(', ') || this.session.baseProfile;
      document.getElementById('matchInfo').innerHTML = `
        Using family data from: <strong>${profiles}</strong><br>
        <span style="font-size: 10px;">Lock more profiles and click Recalculate to improve matching.</span>
      `;
    } else {
      document.getElementById('matchInfo').style.display = 'block';
      document.getElementById('matchInfo').innerHTML = `
        No WikiTree profiles detected. Enter IDs manually, lock them, and click Recalculate.
      `;
    }
    
    this.renderMemberList();
    this.updateStepStatus();
  }

  renderMemberList() {
    const container = document.getElementById('memberList');
    container.innerHTML = '';

    if (!this.members || this.members.length === 0) {
      container.innerHTML = `<div style="padding: 16px; text-align: center; color: #888; font-size: 11px;">No members</div>`;
      return;
    }

    // Get all family members for dropdowns
    const allFamily = this.session?.allFamilyMembers || [];

    this.members.forEach((member, index) => {
      const div = document.createElement('div');
      
      // Determine display status
      let displayStatus = member.matchStatus;
      if (member.error) displayStatus = 'error';
      else if (member.citationApplied) displayStatus = 'success';
      
      div.className = `member-item ${displayStatus} ${member.locked ? 'locked' : ''}`;
      div.dataset.memberId = member.id;
      
      // Build details
      const details = [];
      if (member.relationship) details.push(member.relationship);
      if (member.age) details.push(`Age ${member.age}`);
      if (member.birthYear) details.push(`b.${member.birthYear}`);
      
      // Build dropdown options
      let dropdownOptions = '<option value="">-- Select match --</option>';
      
      // Add possible matches first
      if (member.possibleMatches && member.possibleMatches.length > 0) {
        member.possibleMatches.forEach(match => {
          const selected = member.wikitreeId === match.id ? 'selected' : '';
          const confidence = Math.round(match.confidence * 100);
          dropdownOptions += `<option value="${match.id}" data-numeric="${match.numericId || ''}" ${selected}>${match.id} (${confidence}%) ${match.displayName}</option>`;
        });
      }
      
      // Add all family members that aren't already in possibleMatches
      if (allFamily.length > 0) {
        const possibleIds = new Set((member.possibleMatches || []).map(m => m.id));
        const otherFamily = allFamily.filter(fm => !possibleIds.has(fm.wikitreeId));
        
        if (otherFamily.length > 0) {
          dropdownOptions += '<option disabled>──────────</option>';
          otherFamily.forEach(fm => {
            const selected = member.wikitreeId === fm.wikitreeId ? 'selected' : '';
            dropdownOptions += `<option value="${fm.wikitreeId}" data-numeric="${fm.numericId || ''}" ${selected}>${fm.wikitreeId} - ${fm.firstName} ${fm.lastName}</option>`;
          });
        }
      }
      
      // Error display
      const errorHtml = member.error ? `<div class="member-error">⚠ ${member.error}</div>` : '';
      
      div.innerHTML = `
        <div class="member-row">
          <div class="member-info">
            <div class="member-name">${member.name || 'Unknown'}</div>
            ${details.length > 0 ? `<div class="member-details">${details.join(' • ')}</div>` : ''}
            ${errorHtml}
          </div>
          <span class="status-badge ${displayStatus}">${this.getStatusLabel(displayStatus)}</span>
        </div>
        <div class="member-controls">
          <select class="match-select" data-member-id="${member.id}" ${member.locked ? 'disabled' : ''}>
            ${dropdownOptions}
          </select>
          <input type="text" 
                 class="wikitree-id-input ${member.wikitreeId ? 'has-value' : ''}"
                 placeholder="WikiTree-ID"
                 data-member-id="${member.id}"
                 value="${member.wikitreeId || ''}"
                 ${member.locked ? 'disabled' : ''}
          >
          <button class="btn-small btn-new ${member.matchStatus === 'new' ? 'active' : ''}"
                  data-member-id="${member.id}"
                  data-action="new"
                  ${member.locked ? 'disabled' : ''}>
            New
          </button>
          <button class="btn-lock ${member.locked ? 'locked' : ''}"
                  data-member-id="${member.id}"
                  data-action="lock"
                  title="${member.locked ? 'Unlock to edit' : 'Lock to confirm'}">
            ${member.locked ? '🔒' : '🔓'}
          </button>
        </div>
      `;

      // Event listeners
      const selectEl = div.querySelector('.match-select');
      selectEl.addEventListener('change', (e) => {
        const option = e.target.selectedOptions[0];
        const numericId = option?.dataset?.numeric || null;
        this.setMemberMatch(member.id, e.target.value, numericId);
      });
      
      const inputEl = div.querySelector('.wikitree-id-input');
      inputEl.addEventListener('change', (e) => {
        this.setMemberMatch(member.id, e.target.value.trim(), null);
      });
      inputEl.addEventListener('input', (e) => {
        e.target.classList.toggle('has-value', e.target.value.length > 0);
      });
      
      const newBtn = div.querySelector('[data-action="new"]');
      newBtn.addEventListener('click', () => this.toggleNew(member.id));
      
      const lockBtn = div.querySelector('[data-action="lock"]');
      lockBtn.addEventListener('click', () => this.toggleLock(member.id));

      container.appendChild(div);
    });
  }

  getStatusLabel(status) {
    const labels = {
      auto: 'Auto',
      manual: 'Manual',
      new: 'New',
      unmatched: 'None',
      error: 'Error',
      success: 'Done'
    };
    return labels[status] || status;
  }

  setMemberMatch(memberId, wikitreeId, numericId) {
    const member = this.members.find(m => m.id === memberId);
    if (!member || member.locked) return;
    
    member.wikitreeId = wikitreeId || null;
    member.numericId = numericId || null;
    member.error = null;
    
    if (wikitreeId) {
      member.matchStatus = 'manual';
    } else if (member.matchStatus !== 'new') {
      member.matchStatus = 'unmatched';
    }
    
    this.renderMemberList();
    this.updateStepStatus();
    this.saveToStorage();
  }

  toggleNew(memberId) {
    const member = this.members.find(m => m.id === memberId);
    if (!member || member.locked) return;
    
    if (member.matchStatus === 'new') {
      member.matchStatus = 'unmatched';
      member.wikitreeId = null;
      member.numericId = null;
    } else {
      member.matchStatus = 'new';
      member.wikitreeId = null;
      member.numericId = null;
    }
    
    member.error = null;
    this.renderMemberList();
    this.updateStepStatus();
    this.saveToStorage();
  }

  toggleLock(memberId) {
    const member = this.members.find(m => m.id === memberId);
    if (!member) return;
    
    // Can only lock if there's a wikitreeId or status is 'new'
    if (!member.locked && !member.wikitreeId && member.matchStatus !== 'new') {
      return; // Can't lock without a match or 'new' status
    }
    
    member.locked = !member.locked;
    member.error = null;
    
    this.renderMemberList();
    this.updateStepStatus();
    this.saveToStorage();
  }

  lockAll() {
    this.members.forEach(member => {
      if (member.wikitreeId || member.matchStatus === 'new') {
        member.locked = true;
      }
    });
    
    this.renderMemberList();
    this.updateStepStatus();
    this.saveToStorage();
  }

  async recalculateMatches() {
    const btn = document.getElementById('recalculateBtn');
    btn.disabled = true;
    btn.textContent = 'Working...';
    
    try {
      // Save current state to background
      await this.syncToBackground();
      
      const response = await chrome.runtime.sendMessage({
        action: 'recalculateMatches',
        members: this.members
      });
      
      if (response.error) {
        throw new Error(response.error);
      }
      
      if (response.session) {
        this.session = response.session;
        // Update members but preserve locked status and user-entered IDs
        response.session.members.forEach(newMember => {
          const existingMember = this.members.find(m => m.id === newMember.id);
          if (existingMember && existingMember.locked) {
            // Keep locked member's data
            newMember.wikitreeId = existingMember.wikitreeId;
            newMember.numericId = existingMember.numericId;
            newMember.matchStatus = existingMember.matchStatus;
            newMember.locked = true;
          }
        });
        this.members = response.session.members;
        await this.saveToStorage();
        this.updateUI();
      }
    } catch (err) {
      console.error('Recalculation error:', err);
      document.getElementById('resultsSection').innerHTML = `
        <div class="error-box">Recalculation error: ${err.message}</div>
      `;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Recalculate';
    }
  }

  updateStepStatus() {
    const locked = this.members.filter(m => m.locked).length;
    const withMatch = this.members.filter(m => m.locked && m.wikitreeId).length;
    const newProfiles = this.members.filter(m => m.locked && m.matchStatus === 'new').length;
    
    document.getElementById('step2Status').textContent = `${locked}/${this.members.length} locked`;
    document.getElementById('step3Status').textContent = 
      locked > 0 ? `${withMatch} update, ${newProfiles} new` : '';
  }

  async applyAllCitations() {
    const locked = this.members.filter(m => m.locked);
    
    if (locked.length === 0) {
      alert('Lock at least one profile before applying.');
      return;
    }
    
    const toUpdate = locked.filter(m => m.wikitreeId && m.matchStatus !== 'new');
    const toCreate = locked.filter(m => m.matchStatus === 'new');
    
    const msg = [];
    if (toUpdate.length > 0) msg.push(`Update ${toUpdate.length} profiles`);
    if (toCreate.length > 0) msg.push(`Open ${toCreate.length} new profile forms`);
    
    if (!confirm(`This will:\n• ${msg.join('\n• ')}\n\nContinue?`)) {
      return;
    }
    
    const btn = document.getElementById('applyBtn');
    btn.disabled = true;
    btn.textContent = 'Applying...';
    
    document.getElementById('progressSection').style.display = 'block';
    document.getElementById('progressFill').style.width = '0%';
    document.getElementById('resultsSection').innerHTML = '';
    
    this.failedMembers = [];
    
    const total = locked.length;
    let processed = 0;
    
    const progressListener = (message) => {
      if (message.action === 'citationProgress') {
        processed++;
        const percent = (processed / total) * 100;
        document.getElementById('progressFill').style.width = `${percent}%`;
        document.getElementById('progressText').textContent = 
          `Processing ${processed} of ${total}...`;
        
        // Update member status
        const member = this.members.find(m => m.id === message.memberId);
        if (member) {
          if (message.success) {
            member.citationApplied = true;
            member.error = null;
          } else if (message.error) {
            member.error = message.error;
            this.failedMembers.push(member);
          }
        }
        this.renderMemberList();
      }
    };
    chrome.runtime.onMessage.addListener(progressListener);

    try {
      const changeNote = document.getElementById('changeNote').value || this.session.changeNote;
      
      const response = await chrome.runtime.sendMessage({ 
        action: 'applyAllCitations',
        members: locked,
        changeNote: changeNote,
        citation: this.session.citation
      });
      
      chrome.runtime.onMessage.removeListener(progressListener);
      
      if (response.error) {
        throw new Error(response.error);
      }
      
      const updated = response.results.filter(r => r.success && r.wikitreeId).length;
      const created = response.results.filter(r => r.actionType === 'create' && r.success).length;
      const failed = response.results.filter(r => !r.success).length;
      
      let resultHTML = `<div class="success-box"><strong>Complete!</strong><br>`;
      if (updated > 0) resultHTML += `✓ ${updated} profiles updated<br>`;
      if (created > 0) resultHTML += `✓ ${created} new profile forms opened<br>`;
      if (failed > 0) resultHTML += `✗ ${failed} failed`;
      resultHTML += `</div>`;
      
      if (this.failedMembers.length > 0) {
        resultHTML += `<button id="retryBtn" class="warning" style="margin-top: 6px;">Retry ${this.failedMembers.length} Failed</button>`;
      }
      
      document.getElementById('resultsSection').innerHTML = resultHTML;
      
      // Add retry button handler
      const retryBtn = document.getElementById('retryBtn');
      if (retryBtn) {
        retryBtn.addEventListener('click', () => this.retryFailed());
      }
      
      if (failed === 0) {
        document.getElementById('step3Number').classList.add('complete');
        document.getElementById('step3Status').textContent = '✓';
      }
      
      await this.saveToStorage();
      
    } catch (err) {
      console.error('Apply error:', err);
      document.getElementById('resultsSection').innerHTML = `
        <div class="error-box">Error: ${err.message}</div>
      `;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Apply to Locked Profiles';
      chrome.runtime.onMessage.removeListener(progressListener);
    }
  }

  async retryFailed() {
    if (this.failedMembers.length === 0) return;
    
    const btn = document.getElementById('retryBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Retrying...';
    }
    
    document.getElementById('progressSection').style.display = 'block';
    document.getElementById('progressFill').style.width = '0%';
    
    const total = this.failedMembers.length;
    let processed = 0;
    
    const progressListener = (message) => {
      if (message.action === 'citationProgress') {
        processed++;
        const percent = (processed / total) * 100;
        document.getElementById('progressFill').style.width = `${percent}%`;
        document.getElementById('progressText').textContent = 
          `Retrying ${processed} of ${total}...`;
        
        const member = this.members.find(m => m.id === message.memberId);
        if (member) {
          if (message.success) {
            member.citationApplied = true;
            member.error = null;
          } else if (message.error) {
            member.error = message.error;
          }
        }
        this.renderMemberList();
      }
    };
    chrome.runtime.onMessage.addListener(progressListener);

    try {
      const changeNote = document.getElementById('changeNote').value || this.session.changeNote;
      
      const response = await chrome.runtime.sendMessage({
        action: 'retryFailed',
        failedMembers: this.failedMembers,
        changeNote: changeNote,
        citation: this.session.citation
      });
      
      chrome.runtime.onMessage.removeListener(progressListener);
      
      const newFailed = response.results.filter(r => !r.success);
      this.failedMembers = this.members.filter(m => 
        newFailed.some(f => f.memberId === m.id)
      );
      
      const succeeded = response.results.filter(r => r.success).length;
      
      let resultHTML = '';
      if (succeeded > 0) {
        resultHTML += `<div class="success-box">✓ ${succeeded} retries succeeded</div>`;
      }
      if (this.failedMembers.length > 0) {
        resultHTML += `<div class="error-box">✗ ${this.failedMembers.length} still failed</div>`;
        resultHTML += `<button id="retryBtn" class="warning" style="margin-top: 6px;">Retry ${this.failedMembers.length} Failed</button>`;
      }
      
      document.getElementById('resultsSection').innerHTML = resultHTML;
      
      const newRetryBtn = document.getElementById('retryBtn');
      if (newRetryBtn) {
        newRetryBtn.addEventListener('click', () => this.retryFailed());
      }
      
      await this.saveToStorage();
      
    } catch (err) {
      console.error('Retry error:', err);
      document.getElementById('resultsSection').innerHTML = `
        <div class="error-box">Retry error: ${err.message}</div>
      `;
    } finally {
      chrome.runtime.onMessage.removeListener(progressListener);
    }
  }
}

// Initialize popup
new PopupController();