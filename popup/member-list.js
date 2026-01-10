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
    
    const statusBadge = this.getStatusBadge(member.matchStatus);
    
    // Lock button SVGs
    const lockSvg = `
      <svg class="lock-closed" viewBox="0 0 24 24" fill="currentColor">
        <path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z"/>
      </svg>
      <svg class="lock-open" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 17c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm6-9h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6h1.9c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm0 12H6V10h12v10z"/>
      </svg>
    `;
    
    div.innerHTML = `
      <div class="member-info">
        <div class="member-name" title="${member.name || 'Unknown'}">${member.name || 'Unknown'}</div>
        <div class="member-details">${details.join(' • ')}</div>
      </div>
      <span class="status-badge ${member.matchStatus}">${statusBadge}</span>
      <div class="member-controls">
        ${this.getControlsHtml(member)}
        <button class="btn-lock ${member.locked ? 'locked' : ''}"
                data-member-id="${member.id}"
                title="${member.locked ? 'Unlock' : 'Lock'}">
          ${lockSvg}
        </button>
      </div>
    `;

    this.attachEventListeners(div, member);
    this.container.appendChild(div);
  }

  getControlsHtml(member) {
    if (member.matchStatus === 'new' && !member.locked) {
      // Show parent selector for new profiles
      return `
        <select class="match-select" data-member-id="${member.id}" ${member.locked ? 'disabled' : ''}>
          ${this.getMatchOptions(member)}
        </select>
        <select class="new-parent-select" data-member-id="${member.id}" ${member.locked ? 'disabled' : ''}>
          ${this.getParentOptions(member)}
        </select>
      `;
    } else {
      // Normal match selection
      return `
        <select class="match-select" data-member-id="${member.id}" ${member.locked ? 'disabled' : ''}>
          ${this.getMatchOptions(member)}
        </select>
        <input type="text" 
               class="wikitree-id-input"
               placeholder="ID"
               data-member-id="${member.id}"
               value="${member.wikitreeId || ''}"
               ${member.locked ? 'disabled' : ''}
        >
      `;
    }
  }

  getMatchOptions(member) {
    let options = '<option value="">-- Select --</option>';
    options += '<option value="__NEW__">+ Create New Profile</option>';
    
    // Only add possible matches if confidence > 0.7
    const goodMatches = (member.possibleMatches || []).filter(m => m.confidence > 0.7);
    if (goodMatches.length > 0) {
      goodMatches.forEach(match => {
        const selected = member.wikitreeId === match.id ? 'selected' : '';
        const conf = Math.round(match.confidence * 100);
        options += `<option value="${match.id}" data-numeric="${match.numericId || ''}" ${selected}>${match.id} (${conf}%)</option>`;
      });
    }
    
    // Add all family members
    if (this.allFamily.length > 0) {
      const matchIds = new Set(goodMatches.map(m => m.id));
      const otherFamily = this.allFamily.filter(fm => !matchIds.has(fm.wikitreeId));
      
      if (otherFamily.length > 0) {
        options += '<optgroup label="All Family">';
        otherFamily.forEach(fm => {
          const selected = member.wikitreeId === fm.wikitreeId ? 'selected' : '';
          options += `<option value="${fm.wikitreeId}" data-numeric="${fm.numericId || ''}" ${selected}>${fm.wikitreeId}</option>`;
        });
        options += '</optgroup>';
      }
    }
    
    if (member.matchStatus === 'new') {
      options = options.replace('value="__NEW__"', 'value="__NEW__" selected');
    }
    
    return options;
  }

  getParentOptions(member) {
    let options = '<option value="">-- Select parent --</option>';
    
    // Determine relationship type
    const rel = member.relationship?.toLowerCase() || '';
    let relationshipType = 'child';
    
    if (rel.includes('wife') || rel.includes('husband') || rel.includes('spouse')) {
      relationshipType = 'spouse';
    } else if (rel.includes('father')) {
      relationshipType = 'father';
    } else if (rel.includes('mother')) {
      relationshipType = 'mother';
    }
    
    // Add locked profiles as options
    this.lockedProfiles.forEach(profile => {
      const selected = member.newProfileParent === profile.id ? 'selected' : '';
      options += `<option value="${profile.id}" data-rel="${relationshipType}" ${selected}>
        ${relationshipType} of ${profile.id}
      </option>`;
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
    
    const parentSelectEl = div.querySelector('.new-parent-select');
    if (parentSelectEl) {
      parentSelectEl.addEventListener('change', (e) => {
        const option = e.target.selectedOptions[0];
        const parentId = e.target.value;
        const relation = option?.dataset?.rel || 'child';
        window.memberListCallbacks?.onSetNewParent?.(member.id, parentId, relation);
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
          if (value && selectEl) selectEl.value = value;
        }, 500);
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