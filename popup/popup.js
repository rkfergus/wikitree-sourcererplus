class PopupController {
  constructor() {
    this.session = null;
    this.confirmedMatches = new Set();
    this.init();
  }

  async init() {
    const response = await chrome.runtime.sendMessage({ action: 'getSessionState' });
    if (response?.session) {
      this.session = response.session;
      this.updateUI();
    }
    
    this.bindEvents();
  }

  bindEvents() {
    document.getElementById('extractBtn').addEventListener('click', () => this.extractHousehold());
    document.getElementById('recalculateBtn').addEventListener('click', () => this.recalculateMatches());
    document.getElementById('confirmAllBtn').addEventListener('click', () => this.confirmAllMatches());
    document.getElementById('applyBtn').addEventListener('click', () => this.applyAllCitations());
    
    // Change note auto-save
    document.getElementById('changeNote').addEventListener('input', (e) => {
      if (this.session) {
        this.session.changeNote = e.target.value;
      }
    });
  }

  async extractHousehold() {
    const btn = document.getElementById('extractBtn');
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Extracting...';

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      
      if (!tab.url.includes('familysearch.org') && !tab.url.includes('ancestry.com')) {
        throw new Error('Please navigate to a FamilySearch or Ancestry record page first.');
      }
      
      const data = await chrome.runtime.sendMessage({ action: 'extractHousehold' });
      
      if (!data || !data.householdMembers || data.householdMembers.length === 0) {
        throw new Error('No household members found. Make sure you\'re on a census or record page.');
      }

      // Build basic citation if not from WikiTree Sourcer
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

      this.session = response.session;
      this.updateUI();
      
      // Show extraction results
      document.getElementById('extractionResult').innerHTML = `
        <div class="success-box">
          Extracted ${data.householdMembers.length} household members from ${data.recordTitle || data.sourceType || 'record'}
        </div>
      `;
      
      // Update step status
      document.getElementById('step1Number').classList.add('complete');
      document.getElementById('step1Status').textContent = '✓ Complete';
      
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
      // Reset UI
      document.getElementById('step2').classList.add('disabled');
      document.getElementById('step3').classList.add('disabled');
      return;
    }

    // Enable steps
    document.getElementById('step2').classList.remove('disabled');
    document.getElementById('step3').classList.remove('disabled');
    
    // Set change note
    document.getElementById('changeNote').value = this.session.changeNote;
    
    // Show match info if we detected a WikiTree profile
    if (this.session.baseProfile) {
      document.getElementById('matchInfo').style.display = 'block';
      document.getElementById('matchInfo').innerHTML = `
        Detected WikiTree profile <strong>${this.session.baseProfile}</strong> - using family group for matching
      `;
    }
    
    // Render members
    this.renderMemberList();
    
    // Update step 2 status
    const matchedCount = this.session.members.filter(m => 
      m.matchStatus === 'matched' || (m.matchStatus === 'manual' && m.wikitreeId)
    ).length;
    document.getElementById('step2Status').textContent = 
      `${matchedCount}/${this.session.members.length} matched`;
  }

  renderMemberList() {
    const container = document.getElementById('memberList');
    container.innerHTML = '';

    this.session.members.forEach((member, index) => {
      const isConfirmed = this.confirmedMatches.has(member.id);
      const div = document.createElement('div');
      div.className = `member-item ${member.matchStatus} ${isConfirmed ? 'confirmed' : ''}`;
      
      // Build member details
      let details = [];
      if (member.age) details.push(`Age ${member.age}`);
      if (member.relationship) details.push(member.relationship);
      if (member.birthPlace) details.push(member.birthPlace);
      
      // Build match info
      let matchInfo = '';
      if (member.wikitreeId) {
        let matchLabel = member.wikitreeId;
        if (member.matchSource === 'family') {
          matchLabel += ' (family group)';
        } else if (member.matchSource === 'current_tab') {
          matchLabel += ' (current profile)';
        }
        if (member.matchConfidence) {
          matchLabel += ` [${Math.round(member.matchConfidence * 100)}%]`;
        }
        matchInfo = `<div class="member-match">→ ${matchLabel}</div>`;
      }
      
      div.innerHTML = `
        <div class="member-info">
          <div class="member-name">${member.name || 'Unknown'}</div>
          ${details.length > 0 ? `<div class="member-details">${details.join(' • ')}</div>` : ''}
          ${matchInfo}
        </div>
        <div class="member-controls">
          <span class="status-badge ${member.matchStatus} ${member.matchSource || ''}">
            ${this.getStatusLabel(member.matchStatus)}
          </span>
          ${member.matchStatus !== 'create_new' ? `
            <input type="text" 
                   class="wikitree-id-input ${isConfirmed ? 'confirmed' : ''}"
                   placeholder="WikiTree-ID"
                   data-member-id="${member.id}"
                   value="${member.wikitreeId || ''}"
            >
            <button class="confirm-btn ${isConfirmed ? 'confirmed' : ''}"
                    data-member-id="${member.id}">
              ${isConfirmed ? '✓' : 'Confirm'}
            </button>
          ` : ''}
        </div>
      `;

      // Add event listeners
      const input = div.querySelector('.wikitree-id-input');
      if (input) {
        input.addEventListener('change', (e) => this.updateMemberMatch(member.id, e.target.value));
      }
      
      const confirmBtn = div.querySelector('.confirm-btn');
      if (confirmBtn) {
        confirmBtn.addEventListener('click', () => this.confirmMatch(member.id));
      }

      container.appendChild(div);
    });
  }

  getStatusLabel(status) {
    const labels = {
      matched: '✓ Auto',
      manual: '? Manual',
      create_new: '+ New',
      pending: '...'
    };
    return labels[status] || status;
  }

  updateMemberMatch(memberId, wikitreeId) {
    const member = this.session.members.find(m => m.id === memberId);
    if (!member) return;
    
    if (wikitreeId) {
      member.wikitreeId = wikitreeId;
      member.matchStatus = 'manual';
      member.matchSource = 'user';
    } else {
      member.wikitreeId = null;
      member.matchStatus = 'create_new';
    }
    
    // Remove from confirmed if changed
    this.confirmedMatches.delete(memberId);
    
    this.renderMemberList();
  }

  confirmMatch(memberId) {
    const member = this.session.members.find(m => m.id === memberId);
    if (!member) return;
    
    if (this.confirmedMatches.has(memberId)) {
      this.confirmedMatches.delete(memberId);
    } else if (member.wikitreeId) {
      this.confirmedMatches.add(memberId);
    }
    
    this.renderMemberList();
  }

  confirmAllMatches() {
    this.session.members.forEach(member => {
      if (member.wikitreeId) {
        this.confirmedMatches.add(member.id);
      }
    });
    this.renderMemberList();
  }

  async recalculateMatches() {
    const btn = document.getElementById('recalculateBtn');
    btn.disabled = true;
    btn.textContent = 'Recalculating...';
    
    try {
      // Get confirmed matches
      const confirmedData = {};
      this.session.members.forEach(member => {
        if (this.confirmedMatches.has(member.id) && member.wikitreeId) {
          confirmedData[member.id] = member.wikitreeId;
        }
      });
      
      // Request recalculation with confirmed matches
      const response = await chrome.runtime.sendMessage({
        action: 'recalculateMatches',
        confirmedMatches: confirmedData
      });
      
      if (response.session) {
        this.session = response.session;
        this.updateUI();
      }
    } catch (err) {
      console.error('Recalculation error:', err);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Recalculate Matches';
    }
  }

  async applyAllCitations() {
    // Only process confirmed matches
    const toProcess = this.session.members.filter(m => 
      this.confirmedMatches.has(m.id) && m.wikitreeId
    );
    
    if (toProcess.length === 0) {
      alert('Please confirm at least one match before applying citations.');
      return;
    }
    
    // Update session with confirmed only
    this.session.members.forEach(member => {
      if (!this.confirmedMatches.has(member.id)) {
        member.wikitreeId = null;
        member.matchStatus = 'skipped';
      }
    });
    
    const btn = document.getElementById('applyBtn');
    btn.disabled = true;
    btn.textContent = 'Applying...';
    
    document.getElementById('progressSection').style.display = 'block';
    document.getElementById('progressFill').style.width =   '0%';
    
    let processed = 0;
    
    const progressListener = (message) => {
      if (message.action === 'citationProgress') {
        processed++;
        const percent = (processed / toProcess.length) * 100;
        document.getElementById('progressFill').style.width = `${percent}%`;
        document.getElementById('progressText').textContent = 
          `Processing ${processed} of ${toProcess.length}...`;
      }
    };
    chrome.runtime.onMessage.addListener(progressListener);

    try {
      // Update change note
      this.session.changeNote = document.getElementById('changeNote').value;
      
      const response = await chrome.runtime.sendMessage({ 
        action: 'applyAllCitations',
        session: this.session 
      });
      
      chrome.runtime.onMessage.removeListener(progressListener);
      
      const successful = response.results.filter(r => r.success).length;
      const failed = response.results.filter(r => !r.success).length;
      
      document.getElementById('resultsSection').innerHTML = `
        <div class="success-box">
          <strong>Complete!</strong><br>
          ${successful} citations applied successfully
          ${failed > 0 ? `<br>${failed} failed` : ''}
        </div>
      `;
      
      // Update step status
      document.getElementById('step3Number').classList.add('complete');
      document.getElementById('step3Status').textContent = '✓ Complete';
      
    } catch (err) {
      console.error('Apply error:', err);
      document.getElementById('resultsSection').innerHTML = `
        <div class="error-box">Error: ${err.message}</div>
      `;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Apply Citations to Matched Profiles';
      chrome.runtime.onMessage.removeListener(progressListener);
    }
  }
}

// Initialize popup
new PopupController();