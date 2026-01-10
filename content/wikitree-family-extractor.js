// Extract family information from WikiTree profile page
(function() {
  if (window.extractWikiTreeFamily) return;

  window.extractWikiTreeFamily = function() {
    console.log('Extracting WikiTree family data...');
    
    const data = {
      currentProfile: null,
      familyMembers: []
    };

    // Method 1: Get profile ID from URL
    const urlMatch = window.location.href.match(/wiki\/([A-Za-z]+-\d+)/);
    if (urlMatch) {
      data.currentProfile = urlMatch[1];
      console.log('Found profile ID from URL:', data.currentProfile);
    }

    // Method 2: Look for profile ID in page data attributes
    if (!data.currentProfile) {
      const profileEl = document.querySelector('[data-name], [itemtype*="Person"]');
      if (profileEl && profileEl.dataset.name) {
        data.currentProfile = profileEl.dataset.name;
        console.log('Found profile ID from data attribute:', data.currentProfile);
      }
    }

    // Extract family members from the family group table
    // The table has rows with data-name, data-birthdate, data-relation attributes
    const familyRows = document.querySelectorAll('tr[data-name]');
    console.log('Found family rows:', familyRows.length);
    
    familyRows.forEach(row => {
      const member = {
        wikitreeId: row.dataset.name || '',
        relation: row.dataset.relation || '',
        birthDate: row.dataset.birthdate || ''
      };

      // Get name from link
      const nameLink = row.querySelector('td a[href*="/wiki/"]');
      if (nameLink) {
        member.name = nameLink.textContent.trim();
        
        // Parse name - handle "(Maiden) Married" format
        // Example: "Jane (Staple) Stribley"
        const nameText = member.name;
        const maidenMatch = nameText.match(/^([^(]+)\(([^)]+)\)\s*(.*)$/);
        
        if (maidenMatch) {
          member.firstName = maidenMatch[1].trim();
          member.maidenName = maidenMatch[2].trim();
          member.lastName = maidenMatch[3].trim() || maidenMatch[2].trim();
        } else {
          const parts = nameText.split(/\s+/);
          member.firstName = parts[0] || '';
          member.lastName = parts[parts.length - 1] || '';
        }
      }

      // Get relation from first cell if not in data attribute
      if (!member.relation) {
        const relationCell = row.querySelector('td:first-child');
        if (relationCell) {
          member.relation = relationCell.textContent.trim();
        }
      }

      // Parse birth year from birthdate if present
      if (member.birthDate) {
        const yearMatch = member.birthDate.match(/^(\d{4})/);
        if (yearMatch) {
          member.birthYear = parseInt(yearMatch[1]);
        }
      }

      if (member.wikitreeId) {
        data.familyMembers.push(member);
        console.log('Added family member:', member);
      }
    });

    // If we found the current profile but it's not in family members, add it
    if (data.currentProfile && !data.familyMembers.some(m => m.wikitreeId === data.currentProfile)) {
      // Try to get the person's name from the page
      const pageTitleEl = document.querySelector('h1, .page-title, [itemprop="name"]');
      if (pageTitleEl) {
        const name = pageTitleEl.textContent.trim();
        const parts = name.split(/\s+/);
        data.familyMembers.unshift({
          wikitreeId: data.currentProfile,
          relation: 'Self',
          name: name,
          firstName: parts[0] || '',
          lastName: parts[parts.length - 1] || ''
        });
      }
    }

    console.log('Extraction complete:', data);
    return data;
  };
  
  console.log('WikiTree family extractor loaded');
})();