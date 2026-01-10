(function() {
  if (window.extractWikiTreeFamily) return;

  window.extractWikiTreeFamily = function() {
    console.log('Extracting WikiTree family data from:', window.location.href);
    
    const data = {
      currentProfile: null,
      familyMembers: []
    };

    // Get profile ID from URL
    const urlMatch = window.location.href.match(/wiki\/([A-Za-z]+-\d+)/);
    if (urlMatch) {
      data.currentProfile = urlMatch[1];
    }

    // Extract family members from table rows with data-name attribute
    const familyRows = document.querySelectorAll('tr[data-name]');
    
    familyRows.forEach(row => {
      const wikitreeId = row.dataset.name;
      if (!wikitreeId) return;
      
      const member = {
        wikitreeId: wikitreeId,
        relation: row.dataset.relation || '',
        birthDate: row.dataset.birthdate || '',
        firstName: '',
        lastName: '',
        name: ''
      };

      // Get name from link
      const nameLink = row.querySelector('td a[href*="/wiki/"]');
      if (nameLink) {
        member.name = nameLink.textContent.trim();
        
        // Parse name - handle "(Maiden) Married" format
        const maidenMatch = member.name.match(/^([^(]+)\(([^)]+)\)\s*(.*)$/);
        
        if (maidenMatch) {
          member.firstName = maidenMatch[1].trim();
          member.maidenName = maidenMatch[2].trim();
          member.lastName = maidenMatch[3].trim() || maidenMatch[2].trim();
        } else {
          const parts = member.name.split(/\s+/);
          member.firstName = parts[0] || '';
          member.lastName = parts[parts.length - 1] || '';
        }
      }

      // Get relation from first cell if needed
      if (!member.relation) {
        const firstCell = row.querySelector('td:first-child');
        if (firstCell) {
          member.relation = firstCell.textContent.trim();
        }
      }

      data.familyMembers.push(member);
    });

    // Add current profile if not already in family members
    if (data.currentProfile && !data.familyMembers.some(m => m.wikitreeId === data.currentProfile)) {
      const pageTitle = document.querySelector('h1')?.textContent?.trim() || '';
      const parts = pageTitle.split(/\s+/);
      
      data.familyMembers.unshift({
        wikitreeId: data.currentProfile,
        relation: 'Self',
        name: pageTitle,
        firstName: parts[0] || '',
        lastName: parts[parts.length - 1] || ''
      });
    }

    console.log('Extracted family data:', data.currentProfile, data.familyMembers.length, 'members');
    return data;
  };
})();