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
      return { error: 'Unsupported site', householdMembers: [] };
    }
    
    data.changeNote = data.recordTitle || '';
    
    return data;
  };

  // Get the URL for a specific person in the household
  window.getPersonRecordUrl = function(personIndex) {
    const url = window.location.href;
    
    if (url.includes('ancestry.com') || url.includes('ancestry.co.uk')) {
      // Ancestry URLs for household members
      const householdLinks = document.querySelectorAll('a[href*="/imageviewer/"], a[href*="/discoveryui-content/"]');
      const personLinks = [];
      
      // Find links to individual records
      const table = document.querySelector('table');
      if (table) {
        const rows = table.querySelectorAll('tbody tr, tr:not(:first-child)');
        rows.forEach((row, idx) => {
          const link = row.querySelector('a[href]');
          if (link && link.href) {
            personLinks.push(link.href);
          }
        });
      }
      
      if (personLinks[personIndex]) {
        return personLinks[personIndex];
      }
    } else if (url.includes('familysearch.org')) {
      // FamilySearch URLs for household members
      const personLinks = document.querySelectorAll('a[href*="/ark:/"]');
      const links = [];
      
      personLinks.forEach(link => {
        if (link.href && link.href.includes('/person/')) {
          links.push(link.href);
        }
      });
      
      if (links[personIndex]) {
        return links[personIndex];
      }
    }
    
    return null;
  };

  function extractRecordTitle() {
    // For Ancestry
    const ancestryCollection = document.querySelector('.collectionTitle');
    if (ancestryCollection) {
      const text = ancestryCollection.textContent.trim();
      const match = text.match(/(\d{4})\s+(.+?)\s*Census/i);
      if (match) {
        const year = match[1];
        let location = match[2].trim()
          .replace(/United States|U\.?S\.?/i, 'United States')
          .replace(/\s+/g, ' ');
        return `${year} Census - ${location}`;
      }
      return text;
    }
    
    // For FamilySearch
    const fsTitle = document.querySelector('h2[data-centered] .printCss_pwej6p2, h2 div, h1');
    if (fsTitle) {
      const text = fsTitle.textContent.trim();
      const match = text.match(/([^,]+),\s*Census,\s*(\d{4})/i);
      if (match) {
        let location = match[1].trim()
          .replace(' and Wales', '')
          .replace('United States', 'United States');
        const year = match[2];
        return `${year} Census - ${location}`;
      }
      
      const yearMatch = text.match(/(\d{4})/);
      if (yearMatch && text.toLowerCase().includes('census')) {
        return `${yearMatch[1]} Census`;
      }
      
      return text;
    }
    
    return '';
  }

  function extractFamilySearch() {
    const data = {
      site: 'familysearch',
      sourceType: 'census',
      sourceUrl: window.location.href,
      householdMembers: [],
      censusYear: null,
      recordTitle: extractRecordTitle(),
      sourceInfo: extractFamilySearchSourceInfo()
    };

    const yearMatch = document.body.textContent.match(/(\d{4})\s*(Census|United States Census)/i);
    if (yearMatch) {
      data.censusYear = parseInt(yearMatch[1]);
    }

    const tables = document.querySelectorAll('table');
    for (const table of tables) {
      const headerCells = table.querySelectorAll('th');
      const headers = Array.from(headerCells).map(th => th.textContent.trim().toLowerCase());
      
      if (headers.some(h => h.includes('name')) && 
          (headers.some(h => h.includes('age')) || headers.some(h => h.includes('relation')))) {
        
        const rows = table.querySelectorAll('tbody tr, tr:not(:first-child)');
        rows.forEach((row, index) => {
          if (row.querySelector('th')) return;
          
          const cells = Array.from(row.querySelectorAll('td'));
          if (cells.length < 2) return;
          
          const member = parseRow(cells, headers, index, data.censusYear);
          if (member && member.name) {
            // Get the link for this person
            const link = row.querySelector('a[href]');
            member.recordUrl = link?.href || null;
            data.householdMembers.push(member);
          }
        });
        
        if (data.householdMembers.length > 0) break;
      }
    }

    return data;
  }

  function extractFamilySearchSourceInfo() {
    const info = {
      citation: '',
      repository: 'FamilySearch',
      filmNumber: '',
      pageNumber: ''
    };
    
    // Try to find citation elements
    const sourceSection = document.querySelector('[data-testid="source-citation"], .source-citation');
    if (sourceSection) {
      info.citation = sourceSection.textContent.trim();
    }
    
    return info;
  }

  function extractAncestry() {
    const data = {
      site: 'ancestry',
      sourceType: 'census',
      sourceUrl: window.location.href,
      householdMembers: [],
      censusYear: null,
      recordTitle: extractRecordTitle(),
      sourceInfo: extractAncestrySourceInfo()
    };

    const pageText = document.body.textContent;
    const yearMatch = pageText.match(/(\d{4})\s*(United States|U\.?S\.?|Federal|England|Wales|Scotland)?\s*Census/i);
    if (yearMatch) {
      data.censusYear = parseInt(yearMatch[1]);
    }

    const tables = document.querySelectorAll('table');
    for (const table of tables) {
      const headerRow = table.querySelector('tr');
      if (!headerRow) continue;
      
      const headerCells = headerRow.querySelectorAll('th, td');
      const headers = Array.from(headerCells).map(cell => cell.textContent.trim().toLowerCase());
      
      if (headers.some(h => h.includes('name')) && 
          (headers.some(h => h.includes('age')) || headers.some(h => h.includes('relation')))) {
        
        const rows = table.querySelectorAll('tr');
        let isFirstRow = true;
        
        rows.forEach((row, index) => {
          if (isFirstRow && row.querySelector('th')) {
            isFirstRow = false;
            return;
          }
          if (isFirstRow) isFirstRow = false;
          
          const cells = Array.from(row.querySelectorAll('td'));
          if (cells.length < 2) return;
          
          const member = parseRow(cells, headers, index, data.censusYear);
          if (member && member.name) {
            // Get the link for this person
            const link = row.querySelector('a[href]');
            member.recordUrl = link?.href || null;
            data.householdMembers.push(member);
          }
        });
        
        if (data.householdMembers.length > 0) break;
      }
    }

    return data;
  }

  function extractAncestrySourceInfo() {
    const info = {
      databaseName: '',
      databaseId: '',
      recordId: '',
      sharingToken: '',
      citation: '',
      pageNumber: '',
      folderNumber: '',
      repository: ''
    };
    
    // Extract database info from URL
    const urlMatch = window.location.href.match(/\/(\d+)\/([^/?]+)/);
    if (urlMatch) {
      info.databaseId = urlMatch[1];
      info.recordId = urlMatch[2];
    }
    
    // Extract from page
    const collectionTitle = document.querySelector('.collectionTitle');
    if (collectionTitle) {
      info.databaseName = collectionTitle.textContent.trim();
    }
    
    // Look for source citation section
    const sourceSection = document.querySelector('#sourceCitation, .sourceCitation, [data-testid="source-citation"]');
    if (sourceSection) {
      info.citation = sourceSection.textContent.trim();
    }
    
    // Extract record details
    const recordData = document.querySelectorAll('.recordFieldAndValue, tr[data-field]');
    recordData.forEach(row => {
      const label = row.querySelector('.recordFieldLabel, th')?.textContent?.toLowerCase() || '';
      const value = row.querySelector('.recordFieldValue, td')?.textContent?.trim() || '';
      
      if (label.includes('page')) info.pageNumber = value;
      if (label.includes('folder')) info.folderNumber = value;
    });
    
    // Try to find Ancestry sharing token from page scripts
    const scripts = document.querySelectorAll('script');
    scripts.forEach(script => {
      const content = script.textContent || '';
      const tokenMatch = content.match(/sharingToken["']?\s*[:=]\s*["']([^"']+)["']/);
      if (tokenMatch) {
        info.sharingToken = tokenMatch[1];
      }
    });
    
    return info;
  }

  function parseRow(cells, headers, index, censusYear) {
    const member = {
      id: `ext-${index}`,
      name: '',
      firstName: '',
      lastName: '',
      middleName: '',
      age: '',
      birthYear: null,
      relationship: '',
      gender: '',
      birthPlace: '',
      occupation: '',
      recordUrl: null
    };

    cells.forEach((cell, cellIndex) => {
      const header = headers[cellIndex] || '';
      const value = cell.textContent.trim();
      
      if (header.includes('name') || (cellIndex === 0 && !header)) {
        const link = cell.querySelector('a');
        member.name = link ? link.textContent.trim() : value;
        parseName(member);
      } else if (header.includes('relation')) {
        member.relationship = value;
      } else if (header.includes('sex') || header.includes('gender')) {
        member.gender = value;
      } else if (header.includes('age')) {
        member.age = value;
        if (censusYear) {
          const ageNum = parseInt(value);
          if (!isNaN(ageNum)) {
            member.birthYear = censusYear - ageNum;
          }
        }
      } else if (header.includes('birth') && header.includes('place')) {
        member.birthPlace = value;
      } else if (header.includes('occupation')) {
        member.occupation = value;
      }
    });

    return member;
  }

  function parseName(member) {
    if (!member.name) return;
    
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
})();
