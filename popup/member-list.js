// Member list rendering and interactions
class MemberListManager {
  constructor() {
    this.container = null;
    this.members = [];
    this.allFamily = [];
    this.lockedProfiles = [];
  }

  init(containerId) {
    this.container = document.getElementById(containerId);
  }

  render(members, session) {
    if (!this.container) return;
    
    this.members = members;
    this.allFamily = session?.allFamilyMembers || [];
    this.lockedProfiles = members.filter(m => m.locked && m.wikitreeId).map(m => ({
      id: m.wikitreeId,
      name: m.name
    }));
    
    this.container.innerHTML = '';

    if (!members || members.length === 0) {
      this.container.innerHTML = `<div style="padding: 12px; text-align: center; color: #888; font-size: 10px;">Extract household first</div>`;
      return;
    }

    members.forEach(member => this.renderMember(member));
  }

  renderMember(member) {
    const div = document.createElement('div');
    div.className = `member-item ${member.matchStatus} ${member.locked ? 'locked' : ''}`;
    
    const details = [];
    if (member.relationship) details.push(member.relationship);
    if (member.age) details.push(`${member.age}`);
    if (member.birthYear) details.push(`b.${member.birthYear}`);
    if (member.birthPlace) details.push(member.birthPlace);
    
    const statusBadge = this.getStatusBadge(member.matchStatus);
    const hasCitation = !!member.citation;
    
    const lockSvg = `
      <svg class="lock-closed" viewBox="0 0 24 24" fill="currentColor">
        <path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z"/>
      </svg>
      <svg class="lock-open" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 17c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm6-9h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6h1.9c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm0 12H6V10h12v10z"/>
      </svg>
    `;
    
    let controlsHtml;
    if (member.matchStatus === 'new') {
      controlsHtml = this.getNewProfileControls(member);
    } else {
      controlsHtml = this.getMatchControls(member);
    }
    
    div.innerHTML = `
      <div class="member-row">
        <div class="member-info">
          <div class="member-name">${member.name || 'Unknown'}</div>
          <div class="member-details">${details.join(' • ')}</div>
        </div>
        <span class="status-badge ${member.matchStatus}">${statusBadge}</span>
        <span class="citation-indicator ${hasCitation ? 'has' : 'missing'}" title="${hasCitation ? 'Has citation' : 'Missing citation'}">
          ${hasCitation ? '✓' : '!'}
        </span>
        <button class="btn-lock ${member.locked ? 'locked' : ''}"
                data-member-id="${member.id}"
                title="${member.locked ? 'Unlock' : 'Lock'}">
          ${lockSvg}
        </button>
      </div>
      ${controlsHtml}
    `;

    this.attachEventListeners(div, member);
    this.container.appendChild(div);
  }

  getMatchControls(member) {
    return `
      <div class="match-row">
        <select class="match-select" data-member-id="${member.id}" ${member.locked ? 'disabled' : ''}>
          ${this.getMatchOptions(member)}
        </select>
        <input type="text" 
               class="wikitree-id-input"
               placeholder="WikiTree ID"
               data-member-id="${member.id}"
               value="${member.wikitreeId || ''}"
               ${member.locked ? 'disabled' : ''}
        >
      </div>
    `;
  }

  getNewProfileControls(member) {
    return `
      <div class="match-row">
        <select class="match-select" data-member-id="${member.id}" ${member.locked ? 'disabled' : ''}>
          ${this.getMatchOptions(member)}
        </select>
      </div>
      <div class="new-profile-row">
        <select class="relation-select" data-member-id="${member.id}" ${member.locked ? 'disabled' : ''}>
          <option value="child" ${member.newProfileRelation === 'child' ? 'selected' : ''}>child of</option>
          <option value="sibling" ${member.newProfileRelation === 'sibling' ? 'selected' : ''}>sibling of</option>
          <option value="spouse" ${member.newProfileRelation === 'spouse' ? 'selected' : ''}>spouse of</option>
          <option value="father" ${member.newProfileRelation === 'father' ? 'selected' : ''}>father of</option>
          <option value="mother" ${member.newProfileRelation === 'mother' ? 'selected' : ''}>mother of</option>
        </select>
        <select class="parent-select" data-member-id="${member.id}" ${member.locked ? 'disabled' : ''}>
          <option value="">-- Select profile --</option>
          ${this.getParentOptions(member)}
        </select>
      </div>
    `;
  }

  getMatchOptions(member) {
    let options = '<option value="">-- Select match --</option>';
    options += '<option value="__NEW__"' + (member.matchStatus === 'new' ? ' selected' : '') + '>+ Create New Profile</option>';
    
    // Add possible matches with full info
    const goodMatches = (member.possibleMatches || []).filter(m => m.confidence > 0.5);
    if (goodMatches.length > 0) {
      goodMatches.forEach(match => {
        const selected = member.wikitreeId === match.id ? 'selected' : '';
        const conf = Math.round(match.confidence * 100);
        const years = this.formatYears(match.birthYear, match.deathYear);
        const label = `${match.firstName} ${match.lastName} ${years} [${match.relation}] (${conf}%)`;
        options += `<option value="${match.id}" data-numeric="${match.numericId || ''}" ${selected}>${label}</option>`;
      });
    }
    
    // Add all family members with full info
    if (this.allFamily.length > 0) {
      const matchIds = new Set(goodMatches.map(m => m.id));
      const otherFamily = this.allFamily.filter(fm => !matchIds.has(fm.wikitreeId));
      
      if (otherFamily.length > 0) {
        options += '<optgroup label="All Family">';
        otherFamily.forEach(fm => {
          const selected = member.wikitreeId === fm.wikitreeId ? 'selected' : '';
          const years = this.formatYears(fm.birthYear, fm.deathYear);
          const label = `${fm.firstName} ${fm.lastName} ${years} [${fm.relation}]`;
          options += `<option value="${fm.wikitreeId}" data-numeric="${fm.numericId || ''}" ${selected}>${label}</option>`;
        });
        options += '</optgroup>';
      }
    }
    
    return options;
  }

  formatYears(birthYear, deathYear) {
    const b = birthYear && birthYear !== '0000' ? birthYear : '';
    const d = deathYear && deathYear !== '0000' ? deathYear : '';
    
    if (!b && !d) return '';
    if (b && d) return `(${b}-${d})`;
    if (b) return `(${b}-)`;
    if (d) return `(-${d})`;
    return '';
  }

  getParentOptions(member) {
    let options = '';
    
    // Add locked profiles first
    this.lockedProfiles.forEach(profile => {
      const selected = member.newProfileParent === profile.id ? 'selected' : '';
      options += `<option value="${profile.id}" ${selected}>${profile.id}</option>`;
    });
    
    // Add all family members
    this.allFamily.forEach(fm => {
      if (!this.lockedProfiles.some(p => p.id === fm.wikitreeId)) {
        const selected = member.newProfileParent === fm.wikitreeId ? 'selected' : '';
        const name = `${fm.firstName} ${fm.lastName}`.trim();
        options += `<option value="${fm.wikitreeId}" ${selected}>${fm.wikitreeId} - ${name}</option>`;
      }
    });
    
    return options;
  }

  getStatusBadge(status) {
    const labels = {
      auto: 'Auto',
      manual: 'Set',
      new: 'New',
      unmatched: '?'
    };
    return labels[status] || '?';
  }

  attachEventListeners(div, member) {
    const selectEl = div.querySelector('.match-select');
    if (selectEl) {
      selectEl.addEventListener('change', (e) => {
        const value = e.target.value;
        if (value === '__NEW__') {
          window.memberListCallbacks?.onSetAsNew?.(member.id);
        } else {
          const option = e.target.selectedOptions[0];
          const numericId = option?.dataset?.numeric || null;
          window.memberListCallbacks?.onSetMatch?.(member.id, value, numericId);
        }
      });
    }
    
    const relationSelectEl = div.querySelector('.relation-select');
    if (relationSelectEl) {
      relationSelectEl.addEventListener('change', (e) => {
        window.memberListCallbacks?.onSetRelation?.(member.id, e.target.value);
      });
    }
    
    const parentSelectEl = div.querySelector('.parent-select');
    if (parentSelectEl) {
      parentSelectEl.addEventListener('change', (e) => {
        window.memberListCallbacks?.onSetParent?.(member.id, e.target.value);
      });
    }
    
    const inputEl = div.querySelector('.wikitree-id-input');
    if (inputEl) {
      let typingTimer;
      inputEl.addEventListener('input', (e) => {
        clearTimeout(typingTimer);
        typingTimer = setTimeout(() => {
          const value = e.target.value.trim();
          window.memberListCallbacks?.onSetMatch?.(member.id, value, null);
        }, 300);
      });
    }
    
    const lockBtn = div.querySelector('.btn-lock');
    if (lockBtn) {
      lockBtn.addEventListener('click', () => {
        window.memberListCallbacks?.onToggleLock?.(member.id);
      });
    }
  }
}

window.MemberListManager = MemberListManager;