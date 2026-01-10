
class PopupController {
  constructor() {
    this.session = null;
    this.members = [];
    this.init();
  }

  async init() {
    await this.loadFromStorage();
    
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
    if (!confirm('Clear all data?')) return;
    
    this.session = null;
    this.members = [];
    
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
      
      if (!data) throw new Error('Failed to extract data from page.');
      if (data.error) throw new Error(data.error);
      if (!data.householdMembers || data.householdMembers.length === 0) {
        throw new Error('No household members found.');
      }

      if (!data.citation) {
        data.citation = this.buildBasicCitation(data, tab.url);
      }

      const response = await chrome.runtime.sendMessage({
        action: 'startBulkSession',
        data: { ...data, sourceUrl: tab.url }
      });

      if (response.error) throw new Error(response.error);

      this.session = response.session;
      this.members = JSON.parse(JSON.stringify(response.session.members));
      await this.saveToStorage();
      
      this.updateUI();
      
      const familyCount = this.session.allFamilyMembers?.length || 0;
      const baseInfo = this.session.baseProfile 
        ? ` • Found ${familyCount} family members from ${this.session.baseProfile}` 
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
        <div style="padding: 12px; text-align: center; color: #888; font-size: 10px;">
          Extract household first
        </div>
      `;
      document.getElementById('matchInfo').style.display = 'none';
      return;
    }

    document.getElementById('changeNote').value = this.session.changeNote || '';
    
    const familyCount = this.session.allFamilyMembers?.length || 0;
    const lockedWithIds = this.members.filter(m => m.locked && m.wikitreeId);
    
    if (familyCount > 0 || lockedWithIds.length > 0) {
      document.getElementById('matchInfo').style.display = 'block';
      document.getElementById('matchInfo').innerHTML = `
        ${familyCount} family members available for matching.
        ${lockedWithIds.length > 0 ? `Lock profiles and Recalculate to fetch more.` : ''}
      `;
    } else {
      document.getElementById('matchInfo').style.display = 'block';
      document.getElementById('matchInfo').innerHTML = `
        No WikiTree profile detected. Enter IDs, lock them, and Recalculate.
      `;
    }
    
    this.renderMemberList();
    this.updateStepStatus();
  }

  renderMemberList() {
    const container = document.getElementById('memberList');
    container.innerHTML = '';

    if (!this.members || this.members.length === 0) {
      container.innerHTML = `<div style="padding: 12px; text-align: center; color: #888; font-size: 10px;">No members</div>`;
      return;
    }

    const allFamily = this.session?.allFamilyMembers || [];

    this.members.forEach((member) => {
      const div = document.createElement('div');
      div.className = `member-item ${member.matchStatus} ${member.locked ? 'locked' : ''}`;
      
      // Build details
      const details = [];
      if (member.relationship) details.push(member.relationship);
      if (member.age) details.push(`${member.age}`);
      if (member.birthYear) details.push(`b.${member.birthYear}`);
      
      // Build dropdown options
      let dropdownOptions = '<option value="">-- Select --</option>';
      dropdownOptions += '<option value="__NEW__">+ Create New Profile</option>';
      
      // Add possible matches first (sorted by confidence)
      if (member.possibleMatches && member.possibleMatches.length > 0) {
        dropdownOptions += '<optgroup label="Suggested Matches">';
        member.possibleMatches.forEach(match => {
          const selected = member.wikitreeId === match.id ? 'selected' : '';
          const confidence = Math.round(match.confidence * 100);
          dropdownOptions += `<option value="${match.id}" data-numeric="${match.numericId || ''}" ${selected}>${match.id} (${confidence}%) - ${match.displayName}</option>`;
        });
        dropdownOptions += '</optgroup>';
      }
      
      // Add all family members that aren't in possible matches
      if (allFamily.length > 0) {
        const possibleIds = new Set((member.possibleMatches || []).map(m => m.id));
        const otherFamily = allFamily.filter(fm => !possibleIds.has(fm.wikitreeId));
        
        if (otherFamily.length > 0) {
          dropdownOptions += '<optgroup label="All Family">';
          otherFamily.forEach(fm => {
            const selected = member.wikitreeId === fm.wikitreeId ? 'selected' : '';
            dropdownOptions += `<option value="${fm.wikitreeId}" data-numeric="${fm.numericId || ''}" ${selected}>${fm.wikitreeId} - ${fm.firstName} ${fm.lastName}</option>`;
          });
          dropdownOptions += '</optgroup>';
        }
      }
      
      // Set selected to __NEW__ if status is new
      if (member.matchStatus === 'new') {
        dropdownOptions = dropdownOptions.replace('value="__NEW__"', 'value="__NEW__" selected');
      }
      
      // Lock button SVG icons
      const lockClosedSvg = `<svg class="lock-closed" viewBox="0 0 24 24" fill="currentColor"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z"/></svg>`;
      const lockOpenSvg = `<svg class="lock-open" viewBox="0 0 24 24" fill="currentColor"><path d="M12 17c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm6-9h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6h1.9c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm0 12H6V10h12v10z"/></svg>`;
      
      div.innerHTML = `
        <div class="member-info">
          <div class="member-name" title="${member.name || 'Unknown'}">${member.name || 'Unknown'}</div>
          <div class="member-details">${details.join(' • ')}</div>
        </div>
        <span class="status-badge ${member.matchStatus}">${this.getStatusLabel(member.matchStatus)}</span>
        <div class="member-controls">
          <select class="match-select" data-member-id="${member.id}" ${member.locked ? 'disabled' : ''}>
            ${dropdownOptions}
          </select>
          <input type="text" 
                 class="wikitree-id-input"
                 placeholder="ID"
                 data-member-id="${member.id}"
                 value="${member.wikitreeId || ''}"
                 ${member.locked ? 'disabled' : ''}
          >
          <button class="btn-lock ${member.locked ? 'locked' : ''}"
                  data-member-id="${member.id}"
                  title="${member.locked ? 'Unlock' : 'Lock'}">
            ${lockClosedSvg}
            ${lockOpenSvg}
          </button>
        </div>
      `;

      // Event listeners
      const selectEl = div.querySelector('.match-select');
      selectEl.addEventListener('change', (e) => {
        const value = e.target.value;
        if (value === '__NEW__') {
          this.setMemberAsNew(member.id);
        } else {
          const option = e.target.selectedOptions[0];
          const numericId = option?.dataset?.numeric || null;
          this.setMemberMatch(member.id, value, numericId);
        }
      });
      
      const inputEl = div.querySelector('.wikitree-id-input');
      inputEl.addEventListener('change', (e) => {
        this.setMemberMatch(member.id, e.target.value.trim(), null);
        // Update the dropdown to match
        selectEl.value = e.target.value.trim() || '';
      });
      
      const lockBtn = div.querySelector('.btn-lock');
      lockBtn.addEventListener('click', () => this.toggleLock(member.id));

      container.appendChild(div);
    });
  }

  getStatusLabel(status) {
    const labels = {
      auto: 'Auto',
      manual: 'Set',
      suggested: 'Suggested',
      new: 'New',
      unmatched: '?'
    };
    return labels[status] || '?';
  }

  setMemberMatch(memberId, wikitreeId, numericId) {
    const member = this.members.find(m => m.id === memberId);
    if (!member || member.locked) return;
    
    member.wikitreeId = wikitreeId || null;
    member.numericId = numericId || null;
    
    if (wikitreeId) {
      member.matchStatus = 'manual';
    } else {
      member.matchStatus = 'unmatched';
    }
    
    this.renderMemberList();
    this.updateStepStatus();
    this.saveToStorage();
  }

  setMemberAsNew(memberId) {
    const member = this.members.find(m => m.id === memberId);
    if (!member || member.locked) return;
    
    member.matchStatus = 'new';
    member.wikitreeId = null;
    member.numericId = null;
    
    this.renderMemberList();
    this.updateStepStatus();
    this.saveToStorage();
  }

  toggleLock(memberId) {
    const member = this.members.find(m => m.id === memberId);
    if (!member) return;
    
    // Can lock if has wikitreeId or is marked as new
    if (!member.locked) {
      if (!member.wikitreeId && member.matchStatus !== 'new') {
        return;
      }
    }
    
    member.locked = !member.locked;
    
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
      await this.syncToBackground();
      
      const response = await chrome.runtime.sendMessage({
        action: 'recalculateMatches',
        members: this.members
      });
      
      if (response.error) throw new Error(response.error);
      
      if (response.session) {
        this.session = response.session;
        // Merge - keep locked members' choices, update unlocked
        response.session.members.forEach(newMember => {
          const idx = this.members.findIndex(m => m.id === newMember.id);
          if (idx >= 0) {
            const existing = this.members[idx];
            if (existing.locked) {
              // Keep locked member's data, but update possibleMatches
              newMember.wikitreeId = existing.wikitreeId;
              newMember.numericId = existing.numericId;
              newMember.matchStatus = existing.matchStatus;
              newMember.locked = true;
            }
            this.members[idx] = newMember;
          }
        });
        await this.saveToStorage();
        this.updateUI();
      }
    } catch (err) {
      console.error('Recalculation error:', err);
      document.getElementById('resultsSection').innerHTML = `
        <div class="error-box">Error: ${err.message}</div>
      `;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Recalculate';
    }
  }

  updateStepStatus() {
    const locked = this.members.filter(m => m.locked).length;
    const toUpdate = this.members.filter(m => m.locked && m.wikitreeId && m.matchStatus !== 'new').length;
    const toCreate = this.members.filter(m => m.locked && m.matchStatus === 'new').length;
    
    document.getElementById('step2Status').textContent = `${locked}/${this.members.length} locked`;
    document.getElementById('step3Status').textContent = 
      locked > 0 ? `${toUpdate} edit, ${toCreate} new` : '';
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
    if (toUpdate.length > 0) msg.push(`Open ${toUpdate.length} edit tabs with citation staged`);
    if (toCreate.length > 0) msg.push(`Open ${toCreate.length} new profile forms`);
    
    if (!confirm(`This will:\n• ${msg.join('\n• ')}\n\nYou will need to review and save each tab manually.\n\nContinue?`)) {
      return;
    }
    
    const btn = document.getElementById('applyBtn');
    btn.disabled = true;
    btn.textContent = 'Opening tabs...';
    
    document.getElementById('progressSection').style.display = 'block';
    document.getElementById('progressFill').style.width = '0%';
    document.getElementById('resultsSection').innerHTML = '';
    
    const total = locked.length;
    let processed = 0;
    let errors = 0;
    
    const progressListener = (message) => {
      if (message.action === 'citationProgress') {
        processed++;
        if (!message.success) errors++;
        const percent = (processed / total) * 100;
        document.getElementById('progressFill').style.width = `${percent}%`;
        document.getElementById('progressText').textContent = 
          `Opening ${processed} of ${total}...`;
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
      
      if (response.error) throw new Error(response.error);
      
      const editOpened = response.results.filter(r => r.success && !r.actionType).length;
      const createOpened = response.results.filter(r => r.success && r.actionType === 'create').length;
      const failed = response.results.filter(r => !r.success).length;
      
      let resultHTML = `<div class="success-box">`;
      if (editOpened > 0) resultHTML += `✓ ${editOpened} edit tabs opened<br>`;
      if (createOpened > 0) resultHTML += `✓ ${createOpened} new profile forms opened<br>`;
      resultHTML += `Review and save each tab manually.`;
      if (failed > 0) resultHTML += `<br>✗ ${failed} failed to open`;
      resultHTML += `</div>`;
      
      document.getElementById('resultsSection').innerHTML = resultHTML;
      document.getElementById('step3Number').classList.add('complete');
      document.getElementById('step3Status').textContent = '✓';
      
    } catch (err) {
      console.error('Apply error:', err);
      document.getElementById('resultsSection').innerHTML = `
        <div class="error-box">Error: ${err.message}</div>
      `;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Open Edit Tabs';
      chrome.runtime.onMessage.removeListener(progressListener);
    }
  }
}

new PopupController();