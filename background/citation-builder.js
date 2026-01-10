// Citation builder - generates citations similar to WikiTree Sourcer format
export class CitationBuilder {
  constructor() {
    this.dateAccessed = new Date().toLocaleDateString('en-US', { 
      day: 'numeric', 
      month: 'long', 
      year: 'numeric' 
    });
  }

  buildCitation(member, sourceInfo, site) {
    if (site === 'ancestry') {
      return this.buildAncestryCitation(member, sourceInfo);
    } else if (site === 'familysearch') {
      return this.buildFamilySearchCitation(member, sourceInfo);
    }
    return this.buildGenericCitation(member, sourceInfo);
  }

  buildAncestryCitation(member, sourceInfo) {
    const parts = [];
    
    // Title
    if (sourceInfo.databaseName) {
      parts.push(`* '''${sourceInfo.recordTitle || sourceInfo.databaseName}''': "${sourceInfo.databaseName}"`);
    } else {
      parts.push(`* '''Census Record'''`);
    }
    
    // Repository and details
    const details = [];
    if (sourceInfo.repository) details.push(sourceInfo.repository);
    if (sourceInfo.folderNumber) details.push(`Folder Number: ${sourceInfo.folderNumber}`);
    if (sourceInfo.pageNumber) details.push(`Page Number: ${sourceInfo.pageNumber}`);
    
    if (details.length > 0) {
      parts.push('<br/>' + details.join('; '));
    }
    
    // Ancestry links
    const links = [];
    if (sourceInfo.sharingToken && sourceInfo.recordId) {
      links.push(`{{Ancestry Sharing|${sourceInfo.recordId}|${sourceInfo.sharingToken}}}`);
    }
    if (sourceInfo.databaseId && sourceInfo.recordId) {
      links.push(`{{Ancestry Record|${sourceInfo.databaseId}|${sourceInfo.recordId}}}`);
    }
    
    if (links.length > 0) {
      parts.push('<br/>' + links.join(' - ') + ` (accessed ${this.dateAccessed})`);
    }
    
    // Person details
    const personDetails = this.buildPersonDetails(member);
    if (personDetails) {
      parts.push('<br/>' + personDetails);
    }
    
    return parts.join('');
  }

  buildFamilySearchCitation(member, sourceInfo) {
    const parts = [];
    
    // Title
    parts.push(`* '''${sourceInfo.recordTitle || 'Census Record'}'''`);
    
    // Citation if available
    if (sourceInfo.citation) {
      parts.push(': ' + sourceInfo.citation);
    }
    
    // FamilySearch link
    if (member.recordUrl) {
      parts.push(`<br/>[${member.recordUrl} FamilySearch Record]`);
    }
    
    parts.push(` (accessed ${this.dateAccessed})`);
    
    // Person details
    const personDetails = this.buildPersonDetails(member);
    if (personDetails) {
      parts.push('<br/>' + personDetails);
    }
    
    return parts.join('');
  }

  buildGenericCitation(member, sourceInfo) {
    const parts = [];
    
    parts.push(`* '''${sourceInfo.recordTitle || 'Record'}'''`);
    
    if (sourceInfo.sourceUrl) {
      parts.push(`: [${sourceInfo.sourceUrl} Source Link]`);
    }
    
    parts.push(` (accessed ${this.dateAccessed})`);
    
    const personDetails = this.buildPersonDetails(member);
    if (personDetails) {
      parts.push('<br/>' + personDetails);
    }
    
    return parts.join('');
  }

  buildPersonDetails(member) {
    const details = [];
    
    // Name and age
    let nameAge = member.name || '';
    if (member.age) {
      nameAge += ` (${member.age})`;
    }
    details.push(nameAge);
    
    // Relationship
    if (member.relationship) {
      const rel = member.relationship.toLowerCase();
      if (rel === 'head') {
        details.push('head of household');
      } else {
        details.push(rel);
      }
    }
    
    // Occupation
    if (member.occupation) {
      details.push(member.occupation);
    }
    
    // Location
    if (member.birthPlace) {
      details.push(`Born in ${member.birthPlace}`);
    }
    
    return details.filter(d => d).join(', ') + '.';
  }
}