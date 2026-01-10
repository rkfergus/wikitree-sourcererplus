
(function() {
  if (window.bulkSourcerExtract) return;

  window.bulkSourcerExtract = function() {
    const url = window.location.href;
    let data;
    
    if (url.includes('familysearch.org')) {
      data = extractFamilySearch();
    } else if (url.includes('ancestry.com') || url.includes('ancestry.co.uk')) {
      data = extractAncestry();
    } else {
      data = { error: 'Unsupported site', householdMembers: [] };
    }
    
    // Extract record title for change note
    data.recordTitle = extractRecordTitle();
    data.changeNote = generateChangeNote(data.recordTitle);
    
    return data;
  };

  function extractRecordTitle() {
    // For Ancestry
    const ancestryTitle = document.querySelector('.collectionTitle, h1.pageTitle');
    if (ancestryTitle) {
      const titleText = ancestryTitle.textContent || '';
      const yearMatch = titleText.match(/(\d{4})/);
      const year = yearMatch ? yearMatch[1] : '';
      
      // Extract location
      let location = '';
      if (titleText.includes('England')) location = 'England';
      else if (titleText.includes('Wales')) location = 'Wales';
      else if (titleText.includes('Scotland')) location = 'Scotland';
      else if (titleText.includes('United States')) location = 'United States';
      else if (titleText.includes('U.S.')) location = 'United States';
      
      if (titleText.toLowerCase().includes('census')) {
        return `${year} Census${location ? ' - ' + location : ''}`;
      }
      return titleText.trim();
    }
    
    // For FamilySearch
    const fsTitle = document.querySelector('h2[data-centered] .printCss_pwej6p2, h1, h2');
    if (fsTitle) {
      const titleText = fsTitle.textContent || '';
      const cleanText = titleText.replace(/Census\s*•\s*/, '');
      
      // Parse "England and Wales, Census, 1861" format
      const match = cleanText.match(/([^,]+),\s*Census,\s*(\d{4})/);
      if (match) {
        const location = match[1].trim()
          .replace('and Wales', '')
          .replace('United States', 'United States')
          .trim();
        const year = match[2];
        return `${year} Census - ${location}`;
      }
      
      // Fallback - look for year
      const yearMatch = titleText.match(/(\d{4})/);
      if (yearMatch) {
        const year = yearMatch[1];
        if (titleText.toLowerCase().includes('census')) {
          return `${year} Census`;
        }
      }
      
      return titleText.trim();
    }
    
    return '';
  }

  function generateChangeNote(recordTitle) {
    if (recordTitle) {
      return `Added ${recordTitle} source`;
    }
    return 'Added source citation';
  }

  function extractFamilySearch() {
    const data = {
      site: 'familysearch',
      sourceType: detectRecordType(window.location.href),
      sourceUrl: window.location.href,
      householdMembers: [],
      censusYear: null
    };

    // Better household extraction for FamilySearch
    // They often use React/Angular, so data might be in different places
    
    // Method 1: Look for household table with better selectors
    const possibleTables = [
      document.querySelector('[data-testid="household-table"]'),
      document.querySelector('.household-table'),
      document.querySelector('table[aria-label*="household"]'),
      document.querySelector('table[aria-label*="Household"]'),
      // Generic table but check if it has household-like content
      ...Array.from(document.querySelectorAll('table')).filter(table => {
        const text = table.textContent.toLowerCase();
        return text.includes('name') && (text.includes('age') || text.includes('relationship'));
      })
    ].filter(Boolean);

    if (possibleTables.length > 0) {
      const table = possibleTables[0];
      const rows = table.querySelectorAll('tbody tr, tr:not(:first-child)');
      const headers = extractTableHeaders(table);
      
      rows.forEach((row, index) => {
        const member = parseTableRow(row, headers, index, data.censusYear);
        if (member && member.name) {
          data.householdMembers.push(member);
        }
      });
    }

    // Method 2: Look for list-based layouts (FamilySearch sometimes uses lists)
    if (data.householdMembers.length === 0) {
      const householdLists = document.querySelectorAll('[role="list"] [role="listitem"]');
      householdLists.forEach((item, index) => {
        const nameEl = item.querySelector('[data-testid*="name"], .name, a');
        if (nameEl) {
          const member = {
            id: `fs-${index}`,
            name: nameEl.textContent.trim(),
            age: item.querySelector('[data-testid*="age"]')?.textContent?.trim() || '',
            relationship: item.querySelector('[data-testid*="relationship"]')?.textContent?.trim() || ''
          };
          parseName(member);
          data.householdMembers.push(member);
        }
      });
    }

    // Extract census year
    const yearMatch = document.body.textContent.match(/(\d{4})\s*(Census|United States Census)/i);
    if (yearMatch) {
      data.censusYear = parseInt(yearMatch[1]);
      
      // Calculate birth years
      data.householdMembers.forEach(member => {
        if (member.age && !member.birthYear) {
          const ageNum = parseInt(member.age);
          if (!isNaN(ageNum)) {
            member.birthYear = data.censusYear - ageNum;
          }
        }
      });
    }

    return data;
  }

  function extractAncestry() {
    const data = {
      site: 'ancestry',
      sourceType: detectRecordType(window.location.href),
      sourceUrl: window.location.href,
      householdMembers: [],
      censusYear: null
    };

    // Extract census year first
    const pageText = document.body.textContent;
    const yearMatch = pageText.match(/(\d{4})\s*(United States|U\.?S\.?|Federal|England|Wales|Scotland)?\s*Census/i);
    if (yearMatch) {
      data.censusYear = parseInt(yearMatch[1]);
    }

    // More robust household extraction for Ancestry
    // Look for the household section more specifically
    const householdSection = document.querySelector('#household, .household, [data-section="household"]');
    let householdTable = null;
    
    if (householdSection) {
      householdTable = householdSection.querySelector('table');
    }
    
    if (!householdTable) {
      // Try to find table that looks like household data
      const allTables = document.querySelectorAll('table');
      for (const table of allTables) {
        const headers = Array.from(table.querySelectorAll('th')).map(th => th.textContent.toLowerCase());
        if (headers.some(h => h.includes('name')) && 
            (headers.some(h => h.includes('relation')) || headers.some(h => h.includes('age')))) {
          householdTable = table;
          break;
        }
      }
    }

    if (householdTable) {
      const headers = extractTableHeaders(householdTable);
      const rows = householdTable.querySelectorAll('tbody tr, tr');
      
      rows.forEach((row, index) => {
        // Skip header row
        if (row.querySelector('th')) return;
        
        const cells = Array.from(row.querySelectorAll('td'));
        if (cells.length === 0) return;
        
        const member = {
          id: `anc-${index}`,
          name: '',
          firstName: '',
          lastName: '',
          age: '',
          birthYear: null,
          relationship: '',
          gender: '',
          birthPlace: ''
        };

        cells.forEach((cell, cellIndex) => {
          const header = headers[cellIndex] || '';
          const value = cell.textContent.trim();
          
          if (header.includes('name') || cellIndex === 0) {
            const link = cell.querySelector('a');
            member.name = link ? link.textContent.trim() : value;
            parseName(member);
          } else if (header.includes('relation')) {
            member.relationship = value;
          } else if (header.includes('status') || header.includes('marital')) {
            member.maritalStatus = value;
          } else if (header.includes('sex') || header.includes('gender')) {
            member.gender = value;
          } else if (header.includes('age')) {
            member.age = value;
            if (data.censusYear && value) {
              const ageNum = parseInt(value);
              if (!isNaN(ageNum)) {
                member.birthYear = data.censusYear - ageNum;
              }
            }
          } else if (header.includes('occupation')) {
            member.occupation = value;
          } else if (header.includes('birth') && header.includes('place')) {
            member.birthPlace = value;
          }
        });

        if (member.name) {
          data.householdMembers.push(member);
        }
      });
    }

    return data;
  }

  function extractTableHeaders(table) {
    const headerRow = table.querySelector('thead tr, tr:first-child');
    if (!headerRow) return [];
    
    const headers = Array.from(headerRow.querySelectorAll('th, td')).map(cell => 
      cell.textContent.trim().toLowerCase()
    );
    
    return headers;
  }

  function parseName(member) {
    if (!member.name) return;
    
    // Clean up the name
    member.name = member.name.replace(/\s+/g, ' ').trim();
    
    const parts = member.name.split(' ');
    if (parts.length >= 1) {
      member.firstName = parts[0];
    }
    if (parts.length >= 2) {
      member.lastName = parts[parts.length - 1];
    }
    if (parts.length > 2) {
      member.middleName = parts.slice(1, -1).join(' ');
    }
  }

  function detectRecordType(url) {
    const lowerUrl = url.toLowerCase();
    if (lowerUrl.includes('census')) return 'census';
    if (lowerUrl.includes('birth')) return 'birth';
    if (lowerUrl.includes('death')) return 'death';
    if (lowerUrl.includes('marriage')) return 'marriage';
    if (lowerUrl.includes('baptism')) return 'baptism';
    return 'unknown';
  }
})();