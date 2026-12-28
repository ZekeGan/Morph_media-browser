// The tests that read and write real files, in one program: each program links the whole library again (R-803). Not
// here: error_log and packed_profile, which change something for their whole program.
mod media_server;
mod own_files;
mod thumbnail;
