/* Job status machine, shared by the customer app, tradie app, Airtable and Make.
   Keep these keys identical in the Airtable "Jobs.status" single select and in Make filters. */
window.TT_STATUS = {
  order: ["requested", "offers", "booked", "on_way", "close_by", "arrived", "completed", "confirmed"],
  terminal: ["confirmed", "cancelled", "no_offers"],
  // Customer timeline (no live map in the MVP)
  timeline: [
    { key: "booked",    label: "Job accepted" },
    { key: "on_way",    label: "On their way" },
    { key: "close_by",  label: "Close by" },
    { key: "arrived",   label: "Arrived" },
    { key: "completed", label: "Completed" }
  ],
  customer: {
    requested: { h: "Request sent", sub: "" },
    offers:    { h: "Offers are coming in", sub: "" },
    booked:    { h: "{name} is booked", sub: "Leaving soon" },
    on_way:    { h: "{name} is on the way", sub: "" },
    close_by:  { h: "{name} is close by", sub: "Make sure they can get in" },
    arrived:   { h: "{name} has arrived", sub: "" },
    completed: { h: "Is the job done?", sub: "Confirm to release payment to {name}" },
    confirmed: { h: "All done", sub: "Thanks for confirming" },
    cancelled: { h: "Request cancelled", sub: "You haven't been charged" },
    no_offers: { h: "No one is free right now", sub: "You haven't been charged" },
    handed_back: { h: "{name} can't make it", sub: "Choose what to do next" }
  },
  // In-app alerts (web push). No SMS in the MVP.
  alerts: {
    offer:     { title: "New offer", body: "{name} can be there in {eta} min." },
    on_way:    { title: "{name} is on the way", body: "Arriving by {by}." },
    close_by:  { title: "{name} is close by", body: "Make sure they can get in." },
    arrived:   { title: "{name} has arrived", body: "They're at the door." },
    completed: { title: "Is the job done?", body: "Confirm to release payment." },
    handed_back: { title: "{name} can't make it", body: "Choose another tradie or cancel." }
  }
};
