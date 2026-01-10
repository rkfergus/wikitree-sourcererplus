// Extract family information from WikiTree profile page
(function() {
  if (window.extractWikiTreeFamily) return;

  window.extractWikiTreeFamily = function() {
    const data = {
      currentProfile: null,
      familyMembers: []
    };

    // Get current profile ID from URL or page
    const urlMatch = window.location.href.match(/wiki\/([A-Za-z]+-\d+)/);
    const profileId = urlMatch ? urlMatch[1] : null;
    
    if (!profileId) {
      // Try to get from page content
      const profileEl = document.querySelector('[data-profile-id], .profile-id');
      if (profileEl) {
        data.currentProfile = profileEl.dataset.profileId || profileEl.textContent;
      }
    } else {
      data.currentProfile = profileId;
    }

    // Extract family group table
    const familyTable = document.querySelector('.family-group table, #familyGroupTable, table');
    if (familyTable) {
      const rows = familyTable.querySelectorAll('tr[data-name]');
      
      rows.forEach(row => {
        const member = {
          wikitreeId: row.dataset.name || '',
          relation: row.dataset.relation || '',
          birthDate: row.dataset.birthdate || '',
          name: '',
          firstName: '',
          lastName: ''
        };

        // Get name from link
        const nameLink = row.querySelector('a');
        if (nameLink) {
          member.name = nameLink.textContent.trim();
          
          // Parse name - handle "(Maiden) Married" format
          const nameMatch = member.name.match(/^([^(]+)(?:\(([^)]+)\))?\s*(.*)$/);
          if (nameMatch) {
            member.firstName = nameMatch[1].trim();
            member.maidenName = nameMatch[2] || '';
            member.lastName = nameMatch[3] || member.maidenName;
          }
        }

        // Get relation from first cell if not in data attribute
        if (!member.relation) {
          const relationCell = row.querySelector('td:first-child');
          if (relationCell) {
            member.relation = relation Cell.textContent.trim();
          }
        }

        if (member.wikitreeId) {
          data.familyMembers.push(member);
        }
      });
    }

    return data;
  };
})();