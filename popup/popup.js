class PopupController {
  constructor() {
    this.session = null;
    this.init();
  }

  async init() {
    // Check for existing session
    const response = await chrome.runtime.sendMessage({ action: 'getSessionState' });
    if (response?.session) {
      this.session = response.session;
      this.showSessionView();
    } else {
      this.showInitialView();
    }

    this.bindEvents();
  }

  bindEvents() {
    document.getElementById('extractBtn').addEventListener('click', () => this.extractHousehold());
    document.getElementById('applyBtn').addEventListener('click', () => this.applyAllCitations());
    document.getElementById('newSessionBtn').addEventListener('click', () => this.startNewSession());
  }

  async extractHousehold() {
    const btn = document.getElementById('extractBtn');
    btn.disabled = true;
    btn.textContent = 'Extracting...';

    try {
      // Get current tab
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      
      // Request extraction
      const data = await chrome.runtime.sendMessage({ action: 'extractHousehold' });
      
      if (!data || data.householdMembers.length === 0) {
        alert('No household members found. Make sure you\'re on a census or record page.');
        btn.disabled = false;
        btn.textContent = 'Extract Household Members';
        return;
      }

      // Build citation using WikiTree Sourcer if available
      // For now, we'll generate a basic one
      const citation = this.buildBasicCitation(data, tab.url);

      // Start session
      const response = await chrome.runtime.sendMessage({
        action: 'startBulkSession',
        data: {
          sourceUrl: tab.url,
          sourceType: data.sourceType,
          householdMembers: data.householdMembers,
          citation: citation,
          censusYear: data.censusYear
        }
      });

      this.session = response.session;
      this.showSessionView();

    } catch (err) {
      console.error('Extraction error:', err);
      alert('Error extracting household: ' + err.message);
      btn.disabled = false;
      btn.textContent = 'Extract Household Members';
    }
  }

  buildBasicCitation(data, url) {
    // Basic citation format - ideally integrate with WikiTree Sourcer
    const year = data.censusYear || 'Unknown Year';
    const source = url.includes('familysearch') ? 'FamilySearch' : 'Ancestry';
    
    return `* '''${year} Census''': ${source}, [${url} ${year} Census Record]. Accessed ${new Date().toLocaleDateString()}.`;
  }

  showInitialView() {
    document.getElementById('initialView').classList.add('active');
    document.getElementById('sessionView').classList.remove('active');
    document.getElementById('completeView').classList.remove('active');
  }

  showSessionView() {
    document.getElementById('initialView').classList.remove('active');
    document.getElementById('sessionView').classList.add('active');
    document.getElementById('completeView').classList.remove('active');

    this.renderMemberList();
    document.getElementById('changeNote').value = this.session.changeNote;
  }

  showCompleteView(results) {
    document.getElementById('initialView').classList.remove('active');
    document.getElementById('sessionView').classList.remove('active');
    document.getElementById('completeView').classList.add('active');

    const successful = results.filter(r => r.success).length;
    const failed = results.filter(r => !r.success).length;
    
    document.getElementById('resultsSummary').innerHTML = `
      <p><strong>${successful}</strong> citations applied successfully</p>
      ${failed > 0 ? `<p><strong>${failed}</strong> failed</p>` : ''}
    `;
  }

  renderMemberList() {
    const container = document.getElementById('memberList');
    container.innerHTML = '';

    this.session.members.forEach((member, index) => {
      const div = document.createElement('div');
      div.className = `member-item ${member.matchStatus}`;
      
      div.innerHTML = `
        <div class="member-name">
          <div>${member.name}</div>
          <div class="member-match">
            ${member.matchStatus === 'matched' ? `→ ${member.wikitreeId}` : ''}
          </div>
        </div>
        <span class="status-badge ${member.matchStatus}">
          ${this.getStatusLabel(member.matchStatus)}
        </span>
        ${member.matchStatus === 'manual' || member.matchStatus === 'create_new' ? `
          <input type="text" 
                 class="wikitree-id-input" 
                 placeholder="WikiTree-ID"
                 data-index="${index}"
                 value="${member.wikitreeId || ''}"
          >
        ` : ''}
      `;

      // Add event listener for manual ID input
      const input = div.querySelector('.wikitree-id-input');
      if (input) {
        input.addEventListener('change', (e) => this.updateMemberMatch(index, e.target.value));
      }

      container.appendChild(div);
    });
  }

  getStatusLabel(status) {
    const labels = {
      matched: '✓ Matched',
      manual: '? Manual',
      create_new: '+ New',
      pending: '...'
    };
    return labels[status] || status;
  }

  updateMemberMatch(index, wikitreeId) {
    if (wikitreeId) {
      this.session.members[index].wikitreeId = wikitreeId;
      this.session.members[index].matchStatus = 'manual';
    } else {
      this.session.members[index].wikitreeId = null;
      this.session.members[index].matchStatus = 'create_new';
    }
    this.renderMemberList();
  }

  async applyAllCitations() {
    // Update change note from input
    this.session.changeNote = document.getElementById('changeNote').value;
    
    const btn = document.getElementById('applyBtn');
    btn.disabled = true;
    
    document.getElementById('progressSection').style.display = 'block';
    
    const matchedCount = this.session.members.filter(m => 
      m.wikitreeId && (m.matchStatus === 'matched' || m.matchStatus === 'manual')
    ).length;

    let processed = 0;

    // Listen for progress updates
    const progressListener = (message) => {
      if (message.action === 'citationProgress') {
        processed++;
        const percent = (processed / matchedCount) * 100;
        document.getElementById('progressFill').style.width = `${percent}%`;
        document.getElementById('progressText').textContent = 
          `Processing ${processed} of ${matchedCount}...`;
      }
    };
    chrome.runtime.onMessage.addListener(progressListener);

    try {
      const response = await chrome.runtime.sendMessage({ action: 'applyAllCitations' });
      chrome.runtime.onMessage.removeListener(progressListener);
      this.showCompleteView(response.results);
    } catch (err) {
      console.error('Apply error:', err);
      alert('Error applying citations: ' + err.message);
      btn.disabled = false;
    }
  }

  startNewSession() {
    this.session = null;
    chrome.runtime.sendMessage({ action: 'clearSession' });
    this.showInitialView();
    document.getElementById('extractBtn').disabled = false;
    document.getElementById('extractBtn').textContent = 'Extract Household Members';
  }
}

// Initialize popup
new PopupController();