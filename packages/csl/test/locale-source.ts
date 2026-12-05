/** The fixture locale file as text, which a test that renders reads without the filesystem. */
export const LOCALE_EN = `<?xml version="1.0" encoding="utf-8"?>
<!--
  The locale the citation fixtures read. It is Caotang's own, written for the tests rather than copied: the shipped en-US
  locale is a fetched asset under CC BY-SA (H-11c), and a fixture needs the dozen terms a small style uses, not all 384.
-->
<locale xmlns="http://purl.org/net/xbiblio/csl" version="1.0" xml:lang="en-US">
  <style-options punctuation-in-quote="false"/>
  <date form="text">
    <date-part name="month" suffix=" "/>
    <date-part name="day" suffix=", "/>
    <date-part name="year"/>
  </date>
  <date form="numeric">
    <date-part name="month" form="numeric-leading-zeros" suffix="/"/>
    <date-part name="day" form="numeric-leading-zeros" suffix="/"/>
    <date-part name="year"/>
  </date>
  <terms>
    <term name="and">and</term>
    <term name="and" form="symbol">&#38;</term>
    <term name="et-al">et al.</term>
    <term name="in">in</term>
    <term name="ibid">ibid.</term>
    <term name="circa">circa</term>
    <term name="circa" form="short">ca.</term>
    <term name="no date">no date</term>
    <term name="no date" form="short">n.d.</term>
    <term name="accessed">accessed</term>
    <term name="retrieved">retrieved</term>
    <term name="from">from</term>
    <term name="open-quote">&#8220;</term>
    <term name="close-quote">&#8221;</term>
    <term name="open-inner-quote">&#8216;</term>
    <term name="close-inner-quote">&#8217;</term>
    <term name="page-range-delimiter">&#8211;</term>
    <term name="editor"><single>editor</single><multiple>editors</multiple></term>
    <term name="editor" form="short"><single>ed.</single><multiple>eds.</multiple></term>
    <term name="editor" form="verb">edited by</term>
    <term name="translator"><single>translator</single><multiple>translators</multiple></term>
    <term name="translator" form="short"><single>trans.</single><multiple>trans.</multiple></term>
    <term name="edition"><single>edition</single><multiple>editions</multiple></term>
    <term name="edition" form="short"><single>ed.</single><multiple>eds.</multiple></term>
    <term name="volume"><single>volume</single><multiple>volumes</multiple></term>
    <term name="volume" form="short"><single>vol.</single><multiple>vols.</multiple></term>
    <term name="issue"><single>issue</single><multiple>issues</multiple></term>
    <term name="chapter"><single>chapter</single><multiple>chapters</multiple></term>
    <term name="chapter" form="short"><single>chap.</single><multiple>chaps.</multiple></term>
    <term name="page"><single>page</single><multiple>pages</multiple></term>
    <term name="page" form="short"><single>p.</single><multiple>pp.</multiple></term>
    <term name="paragraph"><single>paragraph</single><multiple>paragraphs</multiple></term>
    <term name="paragraph" form="short"><single>para.</single><multiple>paras.</multiple></term>
    <term name="section"><single>section</single><multiple>sections</multiple></term>
    <term name="section" form="short"><single>sec.</single><multiple>secs.</multiple></term>
    <term name="figure"><single>figure</single><multiple>figures</multiple></term>
    <term name="figure" form="short"><single>fig.</single><multiple>figs.</multiple></term>
    <term name="note"><single>note</single><multiple>notes</multiple></term>
    <term name="ordinal">th</term>
    <term name="ordinal-01">st</term>
    <term name="ordinal-02">nd</term>
    <term name="ordinal-03">rd</term>
    <term name="ordinal-11">th</term>
    <term name="ordinal-12">th</term>
    <term name="ordinal-13">th</term>
    <term name="long-ordinal-01">first</term>
    <term name="long-ordinal-02">second</term>
    <term name="long-ordinal-03">third</term>
    <term name="month-01">January</term>
    <term name="month-02">February</term>
    <term name="month-03">March</term>
    <term name="month-04">April</term>
    <term name="month-05">May</term>
    <term name="month-06">June</term>
    <term name="month-07">July</term>
    <term name="month-08">August</term>
    <term name="month-09">September</term>
    <term name="month-10">October</term>
    <term name="month-11">November</term>
    <term name="month-12">December</term>
    <term name="month-01" form="short">Jan.</term>
    <term name="month-03" form="short">Mar.</term>
    <term name="month-11" form="short">Nov.</term>
  </terms>
</locale>
`;
