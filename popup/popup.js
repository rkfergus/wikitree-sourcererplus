
// Main popup controller
class PopupController {
  constructor() {
    this.session = null;
    this.members = [];
    this.memberList = new MemberListManager();
    this.init();
  }

  async init() {
    this.memberList.init('memberList');
    this.setupCallbacks();
    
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

  setupCallbacks() {
    window.memberListCallbacks = {
      onSetMatch: (memberId, wikitreeId, numericId) => this.setMemberMatch(memberId, wikitreeId, numericId),
      onSetAsNew: (memberId) => this.setMemberAsNew(memberId),
      onSetRelation: (memberId, relation) => this.setNewRelation(memberId, relation),
      onSetParent: (memberId, parentId) => this.setNewParent(memberId, parentId),
      onToggleLock: (memberId) => this.toggleLock(memberId)
    };
  }

  async loadFromStorage() {
    try {
      const result = await chrome.storage.local.get(['bulkSourcerSession', 'bulkSourcerMembers']);
      if (result.bulkSourcerSession) this.session = result.bulkSourcerSession;
      if (result.bulkSourcerMembers) this.members = result.bulkSourcerMembers;
    } catch (err) {
      console.log('Storage error:', err);
    }
  }

  async saveToStorage() {
    try {
      await chrome.storage.local.set({
        bulkSourcerSession: this.session,
        bulkSourcerMembers: this.members
      });
    } catch (err) {
      console.log('Save error:', err);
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
      if (!data) throw new Error('Failed to extract data');
      if (data.error) throw new Error(data.error);
      if (!data.householdMembers?.length) throw new Error('No household members found');

      const response = await chrome.runtime.sendMessage({
        action: 'startBulkSession',
        data: { 
          ...data, 
          sourceUrl: tab.url,
          site: data.site
        }
      });

      if (response.error) throw new Error(response.error);

      this.session = response.session;
      this.members = JSON.parse(JSON.stringify(response.session.members));
      await this.saveToStorage();
      
      this.updateUI();
      
      const familyCount = this.session.allFamilyMembers?.length || 0;
      const citationCount = this.members.filter(m => m.citation).length;
      
      document.getElementById('extractionResult').innerHTML = `
        <div class="success-box">
          Extracted ${data.householdMembers.length} members with ${citationCount} citations.
          ${familyCount > 0 ? ` Found ${familyCount} family members for matching.` : ''}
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

  updateUI() {
    if (!this.session) {
      this.memberList.render([], null);
      document.getElementById('matchInfo').style.display = 'none';
      return;
    }

    document.getElementById('changeNote').value = this.session.changeNote || '';
    
    const familyCount = this.session.allFamilyMembers?.length || 0;
    
    if (familyCount > 0) {
      document.getElementById('matchInfo').style.display = 'block';
      document.getElementById('matchInfo').innerHTML = `
        ${familyCount} family members available. Lock profiles and Recalculate to add more.
      `;
    } else {
      document.getElementById('matchInfo').style.display = 'block';
      document.getElementById('matchInfo').innerHTML = `
        No WikiTree profile detected. Enter IDs, lock them, and click Recalculate.
      `;
    }
    
    this.memberList.render(this.members, this.session);
    this.updateStepStatus();
  }

  setMemberMatch(memberId, wikitreeId, numericId) {
    const member = this.members.find(m => m.id === memberId);
    if (!member || member.locked) return;
    
    member.wikitreeId = wikitreeId || null;
    member.numericId = numericId || null;
    member.matchStatus = wikitreeId ? 'manual' : 'unmatched';
    
    this.memberList.render(this.members, this.session);
    this.updateStepStatus();
    this.saveToStorage();
  }

  setMemberAsNew(memberId) {
    const member = this.members.find(m => m.id === memberId);
    if (!member || member.locked) return;
    
    member.matchStatus = 'new';
    member.wikitreeId = null;
    member.numericId = null;
    
    // Set default relation based on household relationship
    const rel = member.relationship?.toLowerCase() || '';
    if (rel.includes('wife') || rel.includes('husband')) {
      member.newProfileRelation = 'spouse';
    } else if (rel.includes('father')) {
      member.newProfileRelation = 'father';
    } else if (rel.includes('mother')) {
      member.newProfileRelation = 'mother';
    } else if (rel.includes('brother') || rel.includes('sister')) {
      member.newProfileRelation = 'sibling';
    } else {
      member.newProfileRelation = 'child';
    }
    
    this.memberList.render(this.members, this.session);
    this.updateStepStatus();
    this.saveToStorage();
  }

  setNewRelation(memberId, relation) {
    const member = this.members.find(m => m.id === memberId);
    if (!member || member.locked) return;
    
    member.newProfileRelation = relation;
    this.saveToStorage();
  }

  setNewParent(memberId, parentId) {
    const member = this.members.find(m => m.id === memberId);
    if (!member || member.locked) return;
    
    member.newProfileParent = parentId;
    this.memberList.render(this.members, this.session);
    this.saveToStorage();
  }

  toggleLock(memberId) {
    const member = this.members.find(m => m.id === memberId);
    if (!member) return;
    
    if (!member.locked) {
      if (member.matchStatus === 'new') {
        if (!member.newProfileParent) {
          alert('Select a parent profile before locking.');
          return;
        }
      } else if (!member.wikitreeId) {
        return;
      }
    }
    
    member.locked = !member.locked;
    
    this.memberList.render(this.members, this.session);
    this.updateStepStatus();
    this.saveToStorage();
  }

  lockAll() {
    this.members.forEach(member => {
      if (member.wikitreeId || (member.matchStatus === 'new' && member.newProfileParent)) {
        member.locked = true;
      }
    });
    
    this.memberList.render(this.members, this.session);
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
        response.session.members.forEach((newMember, idx) => {
          const existing = this.members.find(m => m.id === newMember.id);
          if (existing) {
            newMember.citation = existing.citation;
            
            if (existing.locked) {
              newMember.wikitreeId = existing.wikitreeId;
              newMember.numericId = existing.numericId;
              newMember.matchStatus = existing.matchStatus;
              newMember.newProfileParent = existing.newProfileParent;
              newMember.newProfileRelation = existing.newProfileRelation;
              newMember.locked = true;
            }
          }
          this.members[idx] = newMember;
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
    
    if (toCreate.some(m => !m.newProfileParent)) {
      alert('Select parent for all new profiles before applying.');
      return;
    }
    
    const msg = [];
    if (toUpdate.length > 0) msg.push(`Open ${toUpdate.length} edit tabs`);
    if (toCreate.length > 0) msg.push(`Open ${toCreate.length} new profile forms`);
    
    if (!confirm(`This will:\n• ${msg.join('\n• ')}\n\nReview and save each manually.\n\nContinue?`)) {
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
    
    const progressListener = (message) => {
      if (message.action === 'citationProgress') {
        processed++;
        const percent = (processed / total) * 100;
        document.getElementById('progressFill').style.width = `${percent}%`;
        document.getElementById('progressText').textContent = `Opening ${processed} of ${total}...`;
      }
    };
    chrome.runtime.onMessage.addListener(progressListener);

    try {
      const changeNote = document.getElementById('changeNote').value || this.session.changeNote;
      
      const response = await chrome.runtime.sendMessage({ 
        action: 'applyAllCitations',
        members: locked,
        changeNote: changeNote
      });
      
      chrome.runtime.onMessage.removeListener(progressListener);
      
      if (response.error) throw new Error(response.error);
      
      const editOpened = response.results.filter(r => r.success && !r.actionType).length;
      const createOpened = response.results.filter(r => r.success && r.actionType === 'create').length;
      const failed = response.results.filter(r => !r.success).length;
      
      let resultHTML = `<div class="success-box">`;
      if (editOpened > 0) resultHTML += `✓ ${editOpened} edit tabs opened<br>`;
      if (createOpened > 0) resultHTML += `✓ ${createOpened} new profile forms opened<br>`;
      resultHTML += `Review and save each manually.`;
      if (failed > 0) resultHTML += `<br>✗ ${failed} failed`;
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