class PopupController {
  constructor() {
    this.session = null;
    this.init();
  }

  async init() {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getSessionState' });
      if (response?.session) {
        this.session = response.session;
        this.updateUI();
      }
    } catch (err) {
      console.error('Error loading session:', err);
    }
    
    this.bindEvents();
  }

  bindEvents() {
    document.getElementById('extractBtn').addEventListener('click', () => this.extractHousehold());
    document.getElementById('recalculateBtn').addEventListener('click', () => this.recalculateMatches());
    document.getElementById('confirmAllBtn').addEventListener('click', () => this.confirmAllMatches());
    document.getElementById('applyBtn').addEventListener('click', () => this.applyAllCitations());
    
    document.getElementById('changeNote').addEventListener('input', (e) => {
      if (this.session) {
        this.session.changeNote = e.target.value;
        this.saveSession();
      }
    });
  }

  async saveSession() {
    if (this.session) {
      await chrome.runtime.sendMessage({ 
        action: 'updateSession', 
        session: this.session 
      });
    }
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
        throw new Error('Navigate to a FamilySearch or Ancestry record page first.');
      }
      
      const data = await chrome.runtime.sendMessage({ action: 'extractHousehold' });
      
      if (!data) {
        throw new Error('Failed to extract data from the page.');
      }
      
      if (data.error) {
        throw new Error(data.error);
      }
      
      if (!data.householdMembers || data.householdMembers.length === 0) {
        throw new Error('No household members found on this page.');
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
      this.updateUI();
      
      const baseInfo = this.session.baseProfile 
        ? ` (detected ${this.session.baseProfile})` 
        : ' (no WikiTree profile detected)';
      
      document.getElementById('extractionResult').innerHTML = `
        <div class="success-box">
          Extracted ${data.householdMembers.length} members from ${data.recordTitle || 'record'}${baseInfo}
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
        <div style="padding: 20px; text-align: center; color: #666;">
          Extract household first
        </div>
      `;
      return;
    }

    document.getElementById('changeNote').value = this.session.changeNote || '';
    
    if (this.session.baseProfile) {
      document.getElementById('matchInfo').style.display = 'block';
      document.getElementById('matchInfo').innerHTML = `
        Using family from <strong>${this.session.baseProfile}</strong> for matching
      `;
    } else {
      document.getElementById('matchInfo').style.display = 'block';
      document.getElementById('matchInfo').innerHTML = `
        No WikiTree profile detected. Enter a WikiTree ID and click Recalculate to use family matching.
      `;
    }
    
    this.renderMemberList();
    this.updateStepStatus();
  }

  renderMemberList() {
    const container = document.getElementById('memberList');
    container.innerHTML = '';

    if (!this.session || !this.session.members) {
      container.innerHTML = `<div style="padding: 20px; text-align: center; color: #666;">No members</div>`;
      return;
    }

    this.session.members.forEach((member, index) => {
      const div = document.createElement('div');
      div.className = `member-item ${member.matchStatus} ${member.confirmed ? 'confirmed' : ''}`;
      div.dataset.memberId = member.id;
      
      // Build details string
      const details = [];
      if (member.relationship) details.push(member.relationship);
      if (member.age) details.push(`Age ${member.age}`);
      if (member.birthYear) details.push(`b.${member.birthYear}`);
      
      // Build match options for dropdown
      let matchOptions = '<option value="">-- Select or enter ID --</option>';
      if (member.possibleMatches && member.possibleMatches.length > 0) {
        member.possibleMatches.forEach(match => {
          const selected = member.wikitreeId === match.id ? 'selected' : '';
          const confidence = Math.round(match.confidence * 100);
          const source = match.source === 'family' ? '(family)' : '';
          matchOptions += `<option value="${match.id}" ${selected}>${match.id} - ${match.displayName} [${confidence}%] ${source}</option>`;
        });
      }
      
      div.innerHTML = `
        <div class="member-row">
          <div class="member-info">
            <div class="member-name">${member.name || 'Unknown'}</div>
            ${details.length > 0 ? `<div class="member-details">${details.join(' • ')}</div>` : ''}
          </div>
          <span class="status-badge ${member.matchStatus}">
            ${this.getStatusLabel(member.matchStatus)}
          </span>
        </div>
        <div class="member-controls">
          ${member.possibleMatches && member.possibleMatches.length > 0 ? `
            <select class="match-select" data-member-id="${member.id}">
              ${matchOptions}
            </select>
          ` : ''}
          <input type="text" 
                 class="wikitree-id-input ${member.wikitreeId ? 'has-value' : ''}"
                 placeholder="WikiTree-ID"
                 data-member-id="${member.id}"
                 value="${member.wikitreeId || ''}"
          >
          <button class="btn-small btn-confirm ${member.confirmed && member.matchStatus !== 'create_new' ? 'confirmed' : ''}"
                  data-member-id="${member.id}"
                  data-action="confirm"
                  ${!member.wikitreeId && member.matchStatus !== 'create_new' ? 'disabled' : ''}>
            ${member.confirmed && member.matchStatus !== 'create_new' ? '✓' : 'Match'}
          </button>
          <button class="btn-small btn-new ${member.confirmed && member.matchStatus === 'create_new' ? 'confirmed' : ''}"
                  data-member-id="${member.id}"
                  data-action="new">
            ${member.confirmed && member.matchStatus === 'create_new' ? '✓ New' : 'New'}
          </button>
        </div>
      `;

      // Event listeners
      const selectEl = div.querySelector('.match-select');
      if (selectEl) {
        selectEl.addEventListener('change', (e) => {
          const input = div.querySelector('.wikitree-id-input');
          input.value = e.target.value;
          this.updateMemberMatch(member.id, e.target.value);
        });
      }
      
      const inputEl = div.querySelector('.wikitree-id-input');
      inputEl.addEventListener('change', (e) => {
        this.updateMemberMatch(member.id, e.target.value);
      });
      inputEl.addEventListener('input', (e) => {
        // Update has-value class while typing
        e.target.classList.toggle('has-value', e.target.value.length > 0);
      });
      
      const confirmBtn = div.querySelector('[data-action="confirm"]');
      confirmBtn.addEventListener('click', () => this.confirmMatch(member.id, false));
      
      const newBtn = div.querySelector('[data-action="new"]');
      newBtn.addEventListener('click', () => this.confirmAsNew(member.id));

      container.appendChild(div);
    });
  }

  getStatusLabel(status) {
    const labels = {
      matched: 'Auto',
      likely: 'Likely',
      manual: 'Manual',
      create_new: 'New',
      unmatched: 'None',
      skipped: 'Skip'
    };
    return labels[status] || status;
  }

  updateMemberMatch(memberId, wikitreeId) {
    const member = this.session.members.find(m => m.id === memberId);
    if (!member) return;
    
    member.wikitreeId = wikitreeId || null;
    member.confirmed = false;
    
    if (wikitreeId) {
      member.matchStatus = 'manual';
    } else {
      member.matchStatus = 'unmatched';
    }
    
    this.renderMemberList();
    this.updateStepStatus();
    this.saveSession();
  }

  confirmMatch(memberId, asNew = false) {
    const member = this.session.members.find(m => m.id === memberId);
    if (!member) return;
    
    if (asNew) {
      member.matchStatus = 'create_new';
      member.wikitreeId = null;
      member.confirmed = true;
    } else if (member.wikitreeId) {
      member.confirmed = !member.confirmed;
    }
    
    this.renderMemberList();
    this.updateStepStatus();
    this.saveSession();
  }

  confirmAsNew(memberId) {
    const member = this.session.members.find(m => m.id === memberId);
    if (!member) return;
    
    // Toggle if already confirmed as new
    if (member.confirmed && member.matchStatus === 'create_new') {
      member.confirmed = false;
      member.matchStatus = 'unmatched';
    } else {
      member.matchStatus = 'create_new';
      member.wikitreeId = null;
      member.confirmed = true;
    }
    
    this.renderMemberList();
    this.updateStepStatus();
    this.saveSession();
  }

  confirmAllMatches() {
    this.session.members.forEach(member => {
      if (member.wikitreeId) {
        member.confirmed = true;
      } else if (member.matchStatus === 'create_new' || member.matchStatus === 'unmatched') {
        member.matchStatus = 'create_new';
        member.confirmed = true;
      }
    });
    
    this.renderMemberList();
    this.updateStepStatus();
    this.saveSession();
  }

  async recalculateMatches() {
    const btn = document.getElementById('recalculateBtn');
    btn.disabled = true;
    btn.textContent = 'Working...';
    
    try {
      // Gather confirmed matches and manual entries
      const confirmedMatches = {};
      const manualEntries = {};
      
      this.session.members.forEach(member => {
        if (member.confirmed && member.wikitreeId) {
          confirmedMatches[member.id] = member.wikitreeId;
        }
        if (member.wikitreeId && !member.confirmed) {
          // User entered but didn't confirm - still use for family detection
          manualEntries[member.id] = {
            wikitreeId: member.wikitreeId,
            confirmed: false
          };
        }
      });
      
      const response = await chrome.runtime.sendMessage({
        action: 'recalculateMatches',
        confirmedMatches,
        manualEntries
      });
      
      if (response.error) {
        throw new Error(response.error);
      }
      
      if (response.session) {
        this.session = response.session;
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
    if (!this.session) return;
    
    const confirmed = this.session.members.filter(m => m.confirmed).length;
    const withMatch = this.session.members.filter(m => m.wikitreeId).length;
    const createNew = this.session.members.filter(m => m.matchStatus === 'create_new' && m.confirmed).length;
    
    document.getElementById('step2Status').textContent = 
      `${confirmed}/${this.session.members.length} confirmed`;
    
    document.getElementById('step3Status').textContent = 
      confirmed > 0 ? `${withMatch} update, ${createNew} new` : '';
  }

  async applyAllCitations() {
    const confirmed = this.session.members.filter(m => m.confirmed);
    
    if (confirmed.length === 0) {
      alert('Please confirm at least one profile (match or new) before applying.');
      return;
    }
    
    const toUpdate = confirmed.filter(m => m.wikitreeId && m.matchStatus !== 'create_new');
    const toCreate = confirmed.filter(m => m.matchStatus === 'create_new');
    
    if (!confirm(`This will:\n- Update ${toUpdate.length} existing profiles\n- Open ${toCreate.length} new profile forms\n\nContinue?`)) {
      return;
    }
    
    const btn = document.getElementById('applyBtn');
    btn.disabled = true;
    btn.textContent = 'Applying...';
    
    document.getElementById('progressSection').style.display = 'block';
    document.getElementById('progressFill').style.width = '0%';
    document.getElementById('resultsSection').innerHTML = '';
    
    const total = confirmed.length;
    let processed = 0;
    
    const progressListener = (message) => {
      if (message.action === 'citationProgress') {
        processed++;
        const percent = (processed / total) * 100;
        document.getElementById('progressFill').style.width = `${percent}%`;
        document.getElementById('progressText').textContent = 
          `Processing ${processed} of ${total}...`;
      }
    };
    chrome.runtime.onMessage.addListener(progressListener);

    try {
      this.session.changeNote = document.getElementById('changeNote').value;
      
      const response = await chrome.runtime.sendMessage({ 
        action: 'applyAllCitations',
        session: this.session 
      });
      
      chrome.runtime.onMessage.removeListener(progressListener);
      
      if (response.error) {
        throw new Error(response.error);
      }
      
      const updated = response.results.filter(r => r.success && r.wikitreeId).length;
      const created = response.results.filter(r => r.action === 'create_new').length;
      const failed = response.results.filter(r => !r.success && r.action !== 'create_new').length;
      
      let resultHTML = `<div class="success-box"><strong>Complete!</strong><br>`;
      if (updated > 0) resultHTML += `${updated} profiles updated<br>`;
      if (created > 0) resultHTML += `${created} new profile forms opened<br>`;
      if (failed > 0) resultHTML += `${failed} failed`;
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
      btn.textContent = 'Apply to Confirmed Profiles';
      chrome.runtime.onMessage.removeListener(progressListener);
    }
  }
}

// Initialize popup
new PopupController();