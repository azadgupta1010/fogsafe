const firebaseConfig = {
  apiKey: "AIzaSyB4d-b6-cjBA7MHsubkqnnYUx4RIlZa26g",
  authDomain: "fog-safty.firebaseapp.com",
  databaseURL: "https://fog-safty-default-rtdb.firebaseio.com",
  projectId: "fog-safty",
  storageBucket: "fog-safty.appspot.com",
  messagingSenderId: "273866133545",
  appId: "1:273866133545:web:b33a2115297f8df2a44c38",
  measurementId: "G-XXD83G2VJ3"
};

// Initialise once. Each page loads only the Firebase modules it needs
// (auth / database / firestore), so nothing here touches those modules.
if (!firebase.apps.length) {
  firebase.initializeApp(firebaseConfig);
}

// Shared social sign-in used by the login and register pages.
function socialLogin(providerName) {
  const providers = {
    google: () => new firebase.auth.GoogleAuthProvider(),
    facebook: () => new firebase.auth.FacebookAuthProvider(),
    github: () => new firebase.auth.GithubAuthProvider()
  };
  return firebase.auth().signInWithPopup(providers[providerName]());
}
